import { Plugin } from "@opencode/plugin"
import { readFile, stat } from "node:fs/promises"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { homedir } from "node:os"
import { join } from "node:path"
import { createWindows, inputWindow } from "./windows.js"
import { choices, formatTokens, parseTokens, resolveLimits } from "./limits.js"
import { rpc } from "./rpc.js"

export { rpc }

const key = (provider, model) => JSON.stringify([provider, model])

// Keep the subscription catalog separate from the editable OpenCode budget.
// The Codex executable only runs on an explicit refresh, never on a chat turn.
const cacheFile = join(process.env.CODEX_HOME || join(homedir(), ".codex"), "models_cache.json")
let cached = { models: [] }
function catalog(text) {
  const data = JSON.parse(text)
  const models = Array.isArray(data) ? data : data.models
  if (!Array.isArray(models)) throw new Error("No Codex model list")
  return models.map(({ slug, context_window, max_context_window }) =>
    ({ slug, context_window, max_context_window }))
}

async function codexCatalog(refresh) {
  if (refresh) {
    const bundled = join(process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local"),
      "Programs", "OpenAI", "Codex", "bin", "codex.exe")
    const command = process.platform === "win32" && (await stat(bundled).catch(() => null))?.isFile()
      ? bundled : "codex"
    const { stdout } = await promisify(execFile)(command, ["debug", "models"], {
      cwd: homedir(), timeout: 15000, windowsHide: true, maxBuffer: 16 * 1024 * 1024,
    })
    const models = catalog(stdout)
    cached = { models, stamp: (await stat(cacheFile).catch(() => ({}))).mtimeMs }
    return models
  }
  try {
    const stamp = (await stat(cacheFile)).mtimeMs
    if (cached.stamp !== stamp) cached = { stamp, models: catalog(await readFile(cacheFile, "utf8")) }
    return cached.models
  } catch {
    return []
  }
}

const error = message => ({ ok: false, message })
const sameRef = (m, ref) => m?.id === ref.modelID && m?.providerID === ref.providerID

export function picker(ctx, windows, loadCodex = codexCatalog) {
  const busy = new Set()

  async function inspect(ref) {
    const { providerID, modelID } = ref
    const subscription = providerID === "openai" &&
      (await ctx.integration.connection.active("openai"))?.method === "oauth"
    let models = []
    let warning = null
    if (subscription) {
      try { models = await loadCodex(Boolean(ref.refresh)) }
      catch {
        models = await loadCodex(false)
        warning = "Codex did not refresh. Showing the last available limits."
      }
    }
    const { model, source } = await windows.read(ref, Boolean(ref.refresh))
    if (!model) return error("That model is no longer available. Select another model.")
    const info = resolveLimits(model, models, source)
    const current = inputWindow(model.limit)
    const physical = inputWindow(source)
    const max = info.max && physical ? Math.min(info.max, physical) : null
    const standard = max && info.standard ? Math.min(info.standard, max) : null
    const values = choices(max, standard)
    if (current && current <= max && !values.includes(current)) {
      values.push(current)
      values.sort((a, b) => a - b)
    }
    return {
      ok: true, providerID, modelID, current, label: formatTokens(current),
      max, standard, source: info.source, maxLabel: formatTokens(max), warning,
      options: values.map(tokens => ({ tokens, label: formatTokens(tokens) })),
    }
  }

  async function preview(ref) {
    const info = await inspect(ref)
    if (!info.ok) return info
    if (!info.max || !info.current) return error("The model catalog does not specify an input window.")
    const tokens = parseTokens(ref.value)
    const min = Math.min(1000, info.max)
    if (!tokens || tokens < min || tokens > info.max) {
      return error(`Enter a whole number of tokens from ${formatTokens(min)} to ${info.maxLabel}.`)
    }
    const reserve = Math.max(Math.floor(tokens * 0.15), tokens >= 32000 ? 16000 : 0)
    return { ...info, tokens, nextLabel: formatTokens(tokens), trigger: tokens - reserve }
  }

  async function apply(ref) {
    const { providerID, modelID } = ref
    const id = key(providerID, modelID)
    if (busy.has(id)) return error("A window change is already in progress.")
    busy.add(id)
    try {
      const plan = await preview(ref)
      if (!plan.ok) return plan
      if (plan.current !== ref.expected) return error("The window has changed. Open the picker again.")
      try {
        if (!(await windows.save(ref, plan.tokens))) {
          return error("OpenCode did not accept that window. Refresh the picker and check for a fixed limit in your config.")
        }
        return await inspect(ref)
      } catch {
        return error("Could not save or verify the window. Refresh limits to check the current value.")
      }
    } finally {
      busy.delete(id)
    }
  }

  async function compact(ref) {
    const session = await ctx.session.get({ sessionID: ref.sessionID })
    if (!sameRef(session.model, ref)) return error("The chat's model changed. Reopen the picker.")
    const queued = await ctx.session.compact({ sessionID: ref.sessionID, delivery: "queue" })
    return { ok: true, messageID: queued.id }
  }
  return { inspect, preview, apply, compact }
}

export default Plugin.define({
  id: rpc.id,
  async setup(ctx) {
    const windows = await createWindows(ctx)
    const registration = await ctx.rpc.register(rpc, picker(ctx, windows))
    return () => registration.dispose()
  },
})
