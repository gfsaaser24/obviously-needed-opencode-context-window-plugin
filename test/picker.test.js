import { strict as assert } from "node:assert"
import test from "node:test"
import vm from "node:vm"
import { readFileSync } from "node:fs"
import { picker } from "../server.js"
import { createWindows } from "../windows.js"
import { rpc } from "../rpc.js"

const gui = readFileSync(new URL("../gui/init.js", import.meta.url), "utf8")
const ref = { providerID: "openai", modelID: "gpt-6.3-astra" }
const baseLimit = { context: 1050000, input: 872000, output: 128000 }
const catalog = [{ slug: ref.modelID, max_context_window: 872000, context_window: 272000 }]
async function fixture({ locked = false, subscription = true, offline = false, stored = new Map(),
  source = baseLimit, failWrite = false, start = baseLimit } = {}) {
  const model = { id: ref.modelID, providerID: ref.providerID, limit: { ...baseLimit } }
  const saves = []
  const compacted = []
  let transform
  const ctx = {
    storage: {
      async scan({ prefix }) {
        return { entries: [...stored].filter(([k]) => k.startsWith(prefix)).map(([key, value]) => ({ key, value })) }
      },
      get: async key => stored.get(key),
      async set(key, value) {
        if (failWrite) throw new Error("Storage unavailable")
        saves.push(value)
        stored.set(key, value)
      },
    },
    model: {
      list: async () => ({ data: [model] }),
      async transform(fn) { transform = fn; await ctx.model.reload() },
      async reload() {
        model.limit = { ...start }
        transform({
          list: () => [model],
          provider: { get: () => ({ models: new Map([[model.id, { limit: source }]]) }) },
          update(provider, id, fn) {
            assert.equal(provider, ref.providerID)
            assert.equal(id, ref.modelID)
            fn(model)
          },
        })
        if (locked) model.limit = { ...start }
      },
    },
    integration: { connection: { active: async () => ({ method: subscription ? "oauth" : "key" }) } },
    session: {
      get: async () => ({ model }),
      compact: async item => { compacted.push(item); return { id: "msg_summary" } },
    },
  }
  const api = picker(ctx, await createWindows(ctx), async refresh => {
    if (refresh && offline) throw new Error("offline")
    return catalog
  })
  return { api, model, stored, saves, compacted }
}

test("an edit changes only the input budget, preserving output and context", async () => {
  const { api, model } = await fixture()
  const result = await api.apply({ ...ref, value: "300k", expected: 872000 })
  assert.equal(result.current, 300000)
  assert.equal(result.max, 872000)
  assert.equal(result.label, "300K")
  assert.deepEqual(model.limit, { ...baseLimit, input: 300000 })
  assert.equal((await api.apply({ ...ref, value: "872k", expected: 300000 })).current, 872000)
})

test("invalid, unsupported, and stale choices never write a budget", async () => {
  const { api, saves } = await fixture()
  for (const value of ["", "-1", "999", "873K", "999M", "1e6"]) {
    assert.equal((await api.apply({ ...ref, value, expected: 872000 })).ok, false)
  }
  assert.equal((await api.apply({ ...ref, value: "500K", expected: 1 })).ok, false)
  assert.equal((await api.inspect({ ...ref, modelID: "missing" })).ok, false)
  assert.equal(saves.length, 0)
})

test("fixed limits prevent the new setting from being persisted", async () => {
  const { api, stored, saves } = await fixture({ locked: true })
  assert.equal((await api.apply({ ...ref, expected: 872000, value: "500k" })).ok, false)
  assert.equal(saves.length, 0)
  assert.equal(stored.size, 0)
})

test("a saved selection survives a new instance and is visible in another open project", async () => {
  const start = { context: 400000, input: 272000, output: 128000 }
  const { api, stored } = await fixture({ start })
  const other = await fixture({ start, stored })
  assert.equal((await api.apply({ ...ref, expected: 272000, value: "872k" })).current, 872000)
  assert.equal((await other.api.inspect(ref)).current, 872000)
  const reopened = await fixture({ start, stored })
  assert.deepEqual(reopened.model.limit, baseLimit)
  assert.deepEqual([...stored.values()], [872000])
  const restricted = await fixture({ start, stored, source: { context: 400000, input: 272000 } })
  assert.equal((await restricted.api.inspect(ref)).max, 272000)
  assert.equal(restricted.model.limit.input, 272000)
})

test("a failed write leaves the previous live window in place", async () => {
  const { api, model, stored } = await fixture({ failWrite: true })
  assert.equal((await api.apply({ ...ref, expected: 872000, value: "300k" })).ok, false)
  assert.equal(stored.size, 0)
  assert.deepEqual(model.limit, baseLimit)
})

test("catalog fallback after refresh failure and on non-subscription accounts", async () => {
  const offline = await fixture({ offline: true })
  const cached = await offline.api.inspect({ ...ref, refresh: true })
  assert.equal(cached.max, 872000)
  assert.match(cached.warning, /did not refresh/)
  const direct = await fixture({ subscription: false })
  await direct.api.apply({ ...ref, expected: 872000, value: "128K" })
  const result = await direct.api.inspect(ref)
  assert.equal(result.source, "catalog")
  assert.equal(result.max, baseLimit.input)
  assert.equal(result.current, 128000)
})

// Run the actual Rune entry point with the UI and the session lifecycle isolated.
async function toolbar({ pick, prompt, used = 0, fixed = 0, busy = false,
  confirm = true, summary = "completed", switchChat = false } = {}) {
  const f = await fixture()
  let slot, menu, turn = busy, sessionId = "ses_test"
  const notices = []
  const tasks = []
  const signal = { Connect() {}, Version: () => 1, Fire() {} }
  const ui = { row: (props, children) => ({ props, children }), text: text => text, icon: icon => icon }
  const services = {
    App: { Route: () => ({ sessionId }), RouteChanged: signal },
    Composer: { Active: () => true, Model: () => ({ providerId: ref.providerID, modelId: ref.modelID }),
      Directory: () => "C:\\sample", PickerChanged: signal },
    Sessions: { Get: () => ({ busy: turn }) }, Models: { Changed: signal },
    Menu: { OpenAsync: async spec => { menu = spec; return pick } },
    Toast: { Info: text => notices.push(text), Error: (_, text) => notices.push(text), Success: text => notices.push(text) },
    Dialog: { ConfirmAsync: async () => confirm, AlertAsync: async x => notices.push(x.title), PromptAsync: async () => prompt },
    Server: {
      OnEvent: () => signal,
      async RpcAsync(name, method, input) {
        assert.equal(name, rpc.id)
        return { ok: true, json: { output: await f.api[method](input) } }
      },
      async RequestAsync(method, url) {
        assert.equal(method, "GET")
        if (url.endsWith("/message/msg_summary")) return { ok: true, json: { data: { status: summary } } }
        assert.match(url, /context\/usage/)
        return { ok: true, json: { data: { window: { measured: f.compacted.length ? 15000 : used, model: f.model },
          prompt: { system: [{ tokens: fixed }], tools: [] } } } }
      },
    },
  }
  const schedule = fn => { tasks.push(Promise.resolve().then(fn)) }
  async function drain() { while (tasks.length) await tasks.shift() }
  const host = { GetService: id => services[id], AddSlot: spec => { slot = spec }, CreateSignal: () => signal }
  vm.runInNewContext(gui, {
    module: {}, require: name => name === "@opencode/ui" ? ui : { defineWindow: init => init(host) },
    task: { spawn: schedule, defer: schedule, wait: async () => { turn = false; if (switchChat) sessionId = "ses_other" } },
  })
  await drain()
  const trigger = slot.render({ Memo: (_, __, fn) => fn(), Handler: fn => fn }, {}).children[0]
  assert.equal(slot.at, "composer.toolbar")
  assert.equal(trigger.children[0], "872K")
  trigger.props.onPress()
  await drain()
  assert.equal(trigger.props.key, menu.anchorKey)
  assert.deepEqual(Array.from(menu.items.filter(i => i.checked), item => item.id), ["872000"])
  return { ...f, notices }
}

test("toolbar custom choice while busy waits for idle, then applies", async () => {
  const f = await toolbar({ pick: "custom", prompt: "384k", busy: true, used: 150000 })
  assert.equal(f.model.limit.input, 384000)
  assert.equal(f.compacted.length, 0)
})

test("compaction waits for the correct summary, then applies the smaller window", async () => {
  const f = await toolbar({ pick: "272000", used: 550000, fixed: 170000 })
  assert.deepEqual(f.compacted, [{ sessionID: "ses_test", delivery: "queue" }])
  assert.equal(f.model.limit.input, 272000)
})

test("cancel, failed compaction, oversized fixed prompt and changed tabs preserve the window", async () => {
  for (const options of [{ confirm: false }, { summary: "failed" }, { fixed: 300000 },
    { busy: true, switchChat: true }, { pick: "custom", prompt: null }]) {
    const f = await toolbar({ pick: "272000", used: 550000, ...options })
    assert.equal(f.saves.length, 0)
    assert.equal(f.model.limit.input, 872000)
  }
})
