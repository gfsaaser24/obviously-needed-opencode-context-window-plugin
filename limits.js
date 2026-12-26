function positive(n) {
  return Number.isSafeInteger(n) && n > 0
}

export function resolveLimits(model, codexModels = [], originalLimit) {
  const openAI = model?.providerID === "openai"
  const slug = model?.modelID || model?.id
  const match = openAI && slug && codexModels.find(entry => entry?.slug === slug)
  if (match) {
    const { max_context_window: ceiling, context_window: normal } = match
    const max = positive(ceiling) ? ceiling : normal
    if (positive(max)) {
      return { max, standard: positive(normal) ? Math.min(normal, max) : max, source: "codex" }
    }
  }

  const { input, context } = originalLimit || model?.limit || {}
  const max = input == null ? context : context == null ? input
    : positive(input) && positive(context) ? Math.min(input, context) : null
  if (!positive(max)) return { max: null, standard: null, source: "unknown" }
  return { max, standard: max, source: "catalog" }
}

export function choices(max, standard) {
  if (!positive(max)) return []
  const presets = max < 128000 ? [1000, 2000, 4000, 8000, 16000, 32000, 64000] : []
  const values = new Set([...presets, 128000, 272000, 500000, standard, max])
  return [...values].filter(n => positive(n) && n <= max).sort((a, b) => a - b)
}

export function parseTokens(text) {
  if (typeof text !== "string") return null
  const value = text.trim()
  let n
  if (/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(value)) {
    n = Number(value.replaceAll(",", ""))
  } else {
    const parts = /^(\d+)(?:\.(\d+))?([km])$/i.exec(value)
    if (!parts) return null
    // Shift decimal digits exactly, without rounding fractional tokens.
    const places = parts[3].toLowerCase() === "k" ? 3 : 6
    const fraction = (parts[2] || "").replace(/0+$/, "")
    if (fraction.length > places) return null
    n = Number(parts[1] + fraction.padEnd(places, "0"))
  }
  return positive(n) ? n : null
}

export function formatTokens(n) {
  if (!positive(n)) return "—"
  if (n >= 1000000 && n % 10000 === 0) return `${n / 1000000}M`
  if (n % 1000 === 0) return `${n / 1000}K`
  return n.toLocaleString("en-US")
}
