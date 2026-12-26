const plugin = require("@opencode/plugin")
const ui = require("@opencode/ui")
const rpcID = "obviously-needed-opencode-context-window-plugin"

module.exports = plugin.defineWindow((ctx) => {
  const Composer = ctx.GetService("Composer")
  const Sessions = ctx.GetService("Sessions")
  const Models = ctx.GetService("Models")
  const App = ctx.GetService("App")
  const Menu = ctx.GetService("Menu")
  const Server = ctx.GetService("Server")
  const Dialog = ctx.GetService("Dialog")
  const Toast = ctx.GetService("Toast")
  const changed = ctx.CreateSignal()
  const anchor = "context-window-button"
  let state = null
  let loading = ""
  let generation = 0
  let open = false
  let pending = ""
  let scheduled = false

  function selection() {
    const route = App.Route()
    const model = Composer.Model()
    if (!model || !model.providerId || !model.modelId || !Composer.Active()) return null
    const server = route.server || "local"
    const directory = Composer.Directory() || route.directory
    const sessionID = route.sessionId
    const ref = { providerID: model.providerId, modelID: model.modelId }
    const key = JSON.stringify([server, directory, sessionID, ref.providerID, ref.modelID])
    return { key, server, directory, sessionID, ref }
  }

  function active(target) {
    const current = selection()
    return current && current.key === target.key
  }

  async function request(target, method, extra) {
    const res = await Server.RpcAsync(rpcID, method, { ...target.ref, ...extra },
      { directory: target.directory, server: target.server, timeout: 30 })
    const data = res && res.json && (res.json.output || res.json)
    if (!res || !res.ok || !data) throw new Error("Could not reach Context window on this server.")
    if (!data.ok) throw new Error(data.message || "OpenCode could not read this model.")
    return data
  }

  async function read(target, path) {
    const response = await Server.RequestAsync("GET", path, undefined, { server: target.server })
    return response && response.ok && response.json ? response.json.data : null
  }

  function update(target, info) {
    if (!active(target)) return
    state = { key: target.key, info }
    changed.Fire()
  }

  async function refresh(target, force) {
    const seq = ++generation
    loading = target.key
    try {
      const info = await request(target, "inspect", { refresh: force })
      if (generation === seq) update(target, info)
      return info
    } catch (e) {
      if (generation === seq) update(target, null)
      if (force) throw e
    } finally {
      if (generation === seq) loading = ""
    }
  }

  // Catalog refreshes are event-driven. Never query usage while the user types.
  function schedule() {
    if (scheduled || pending) return
    scheduled = true
    task.defer(() => {
      scheduled = false
      const target = selection()
      if (target && target.key !== loading && !pending) task.spawn(() => refresh(target, false))
    })
  }
  Models.Changed.Connect(schedule)
  App.RouteChanged.Connect(schedule)
  Composer.PickerChanged.Connect(picker => { if (!picker) schedule() })
  Server.OnEvent("model.updated").Connect(schedule)

  function format(n) {
    return n >= 1000 ? `${Math.ceil(n / 1000)}K` : String(n)
  }

  async function usage(target) {
    const data = await read(target, `/api/experimental/session/${target.sessionID}/context/usage?topItems=1`)
    if (!data || !data.window) throw new Error("Could not check the current conversation size. Try again.")
    const w = data.window
    const fixed = [...(data.prompt?.system || []), ...(data.prompt?.tools || [])]
      .reduce((sum, item) => sum + (item.tokens || 0), 0)
    return { used: w.measured || data.estimatedTotal || 0, fixed, model: w.model }
  }

  function busy(target) {
    return Sessions.Get(target.sessionID, target.server)?.busy === true
  }

  async function finishTurn(target) {
    if (!busy(target)) return true
    const wait = await Dialog.ConfirmAsync({
      title: "Apply after this turn?",
      body: "The agent is working. Keep this chat open to apply the smaller window when the turn finishes. Switching chats cancels the change.",
      confirmLabel: "Wait for turn", cancelLabel: "Cancel",
    })
    if (!wait) return false
    pending = "Waiting…"
    changed.Fire()
    for (let i = 0; i < 150; i++) {
      if (!active(target)) return false
      if (!busy(target)) return true
      await task.wait(2)
    }
    throw new Error("The agent is still working. Try again after this turn.")
  }

  async function shrink(target, plan) {
    if (!target.sessionID) return true
    if (!(await finishTurn(target))) return false
    const current = await usage(target)
    if (!active(target)) return false
    if (current.fixed >= plan.tokens) {
      await Dialog.AlertAsync({
        title: "The prompt alone is too large",
        body: `The current instructions and tools use about ${format(current.fixed)} tokens. Choose a larger window or disable unused skills and start a new chat.`,
      })
      return false
    }
    if (current.used < plan.trigger) return true
    if (current.model && (current.model.id !== target.ref.modelID || current.model.providerID !== target.ref.providerID)) {
      throw new Error("The last reply used another model. Compact the chat before reducing the window.")
    }
    const yes = await Dialog.ConfirmAsync({
      title: `Compact before switching to ${plan.nextLabel}?`,
      body: `This chat uses about ${format(current.used)} tokens. OpenCode will summarize older messages and keep the full chat history. The window will change for this model only after compaction succeeds.`,
      confirmLabel: "Compact and apply", cancelLabel: "Cancel",
    })
    if (!yes || !active(target)) return false
    if (busy(target)) throw new Error("A new turn started. The window was not changed.")
    pending = "Compacting…"
    changed.Fire()
    const result = await request(target, "compact", { sessionID: target.sessionID })
    Toast.Info("Compacting chat", "The current window stays in use until the summary is ready.")
    for (let i = 0; i < 100; i++) {
      await task.wait(i < 5 ? 1 : 3)
      if (!active(target)) {
        Toast.Info("Window change canceled", "Return to the original chat to change its model window.")
        return false
      }
      const msg = await read(target, `/api/session/${target.sessionID}/message/${result.messageID}`)
      if (msg?.status === "failed") throw new Error("Compaction failed. The window was not changed.")
      if (msg?.status !== "completed") continue
      const after = await usage(target)
      if (after.used >= plan.tokens || after.fixed >= plan.tokens) {
        throw new Error("The summary and instructions still exceed that window. Choose a larger size.")
      }
      return true
    }
    throw new Error("The summary is still pending. The window was not changed.")
  }

  async function choose(target, value) {
    const plan = await request(target, "preview", { value })
    if (!active(target) || plan.tokens === plan.current) return
    if (plan.tokens < plan.current && !(await shrink(target, plan))) return
    if (!active(target)) return
    pending = "Applying…"
    changed.Fire()
    const updated = await request(target, "apply", { value, expected: plan.current })
    update(target, updated)
    Toast.Success(`Context window set to ${updated.label}`, "Saved for this model. Applies on the next model call.")
  }

  function entries(info) {
    const rows = [{ id: "heading", title: "Context window", enabled: false,
      detail: info.source === "codex" ? "Codex" : "OpenCode" }]
    if (info.max && info.current) {
      for (const item of info.options) {
        const isMax = item.tokens === info.max
        const isDefault = item.tokens === info.standard && info.source === "codex"
        const detail = isMax ? (info.source === "codex" ? "Maximum" : "Catalog limit")
          : isDefault ? "Default" : ""
        rows.push({ id: String(item.tokens), title: item.label, detail, checked: item.tokens === info.current })
      }
      rows.push({ kind: "separator" }, { id: "custom", title: "Custom…" })
    } else {
      rows.push({ id: "unknown", title: "No published limit", enabled: false })
    }
    rows.push({ id: "refresh", title: "Refresh limits" })
    return rows
  }

  async function show() {
    if (open || pending) return
    const target = selection()
    if (!target) return
    open = true
    changed.Fire()
    try {
      const info = state?.key === target.key && state.info || await refresh(target, false)
      if (!info) throw new Error("Could not read this model. Check the plugin in Settings → Extensions.")
      if (!active(target)) return
      const pick = await Menu.OpenAsync({
        anchorKey: anchor, label: "Context window", side: "top", align: "start",
        minWidth: 218, items: entries(info),
      })
      if (!pick || !active(target)) return
      let value = pick
      if (pick === "custom") {
        value = await Dialog.PromptAsync({
          title: "Custom context window",
          body: `Input tokens for this model, up to ${info.maxLabel}. You can enter 128K or 128000.`,
          initial: String(info.current), confirmLabel: "Apply", cancelLabel: "Cancel",
        })
        if (value == null || !active(target)) return
      }
      pending = pick === "refresh" ? "Refreshing…" : "Checking…"
      changed.Fire()
      if (pick === "refresh") {
        const result = await refresh(target, true)
        if (result.warning) Toast.Info(result.warning)
        else Toast.Info(result.max ? `Maximum input: ${result.maxLabel}` : "No published limit",
          result.source === "codex" ? "From the Codex model catalog." : "From the OpenCode model catalog.")
      } else {
        await choose(target, value.trim() || " ")
      }
    } catch (e) {
      Toast.Error("Context window", e.message || String(e))
    } finally {
      pending = ""
      open = false
      changed.Fire()
      schedule()
    }
  }

  ctx.AddSlot({
    id: "context-window",
    at: "composer.toolbar",
    render(view, props) {
      const target = selection()
      if (!target) return null
      if (state?.key !== target.key && target.key !== loading) schedule()
      const info = state?.key === target.key ? state.info : null
      const label = pending || (info?.current ? info.label : "Context")
      const help = info?.current ? `Input window: ${info.label} · ${info.maxLabel} max · Saved per model`
        : "Choose a context window for this model"
      // Rune assigns the memo's key to the root node. Keep the menu anchor on
      // a child so the popup can find it after the toolbar is laid out.
      return view.Memo("context-window", `${target.key}:${changed.Version()}:${props.compact}`, () =>
        ui.row({ align: "center" }, [ui.row({
          key: anchor, role: "button", label: `Context window: ${label}`, help, helpSide: "top",
          focusable: true, menuTrigger: true, cursor: "pointer", h: 28, align: "center",
          pl: props.compact ? 5 : 11, pr: 7, gap: 4, radius: 6,
          fill: open ? "surface-selected" : undefined, hover: "surface-hover", press: "surface-press",
          onPress: view.Handler(() => task.spawn(show)),
        }, [
          ui.text(label, { size: 13, lineHeight: 20, weight: "medium", tabular: true, color: open ? "text-strong" : "text-base" }),
          ui.icon("chevron-down", { size: 16, color: open ? "icon-base" : "icon-weak" }),
        ])]))
    },
  })
  schedule()
})
