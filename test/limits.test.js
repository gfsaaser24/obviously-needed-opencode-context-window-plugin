import test from "node:test"
import assert from "node:assert/strict"
import { choices, formatTokens, parseTokens, resolveLimits } from "../limits.js"

const slug = "gpt-6.3-astra"
const cache = [{ slug, context_window: 272000, max_context_window: 872000 }]
const model = { providerID: "openai", id: slug, limit: { input: 128000, context: 256000, output: 64000 } }

test("Codex uses the backing model for speed variants, independent of current settings", () => {
  for (const id of [slug, `${slug}-fast`, `${slug}-ultrafast`]) {
    assert.deepEqual(resolveLimits({ ...model, id, modelID: slug }, cache),
      { max: 872000, standard: 272000, source: "codex" })
  }
  assert.equal(resolveLimits(model, cache).max, 872000)
  assert.equal(resolveLimits(model, [{ slug, context_window: 500000 }]).max, 500000)
})

test("no Codex override for other auth, providers or unmatched backing models", () => {
  assert.equal(resolveLimits(model, []).max, 128000)
  assert.equal(resolveLimits({ ...model, providerID: "proxy" }, cache).max, 128000)
  assert.equal(resolveLimits({ ...model, modelID: "other" }, cache).max, 128000)
})

test("trusted catalog input is capped by context; output is never subtracted", () => {
  const other = { ...model, providerID: "other" }
  assert.deepEqual(resolveLimits(other, [], { input: 200000, context: 300000 }),
    { max: 200000, standard: 200000, source: "catalog" })
  assert.equal(resolveLimits(other, [], { input: 400000, context: 300000 }).max, 300000)
  assert.equal(resolveLimits(other, [], { context: 300000, output: 50000 }).max, 300000)
  assert.equal(resolveLimits({ limit: { input: 4096 } }).max, 4096)
  assert.equal(resolveLimits({ limit: { input: 4096, context: 0 } }).max, null)
  for (const context of [undefined, 0, -1, 3.5, Infinity, "500000"]) {
    assert.equal(resolveLimits({ limit: { context } }).max, null)
  }
})

test("presets stay sorted, unique and within the ceiling", () => {
  assert.deepEqual(choices(872000, 272000), [128000, 272000, 500000, 872000])
  assert.deepEqual(choices(500000, 200000), [128000, 200000, 272000, 500000])
  assert.deepEqual(choices(8192, 9000), [1000, 2000, 4000, 8000, 8192])
  assert.deepEqual(choices(1, 0.5), [1])
  assert.deepEqual(choices(null, 123), [])
})

test("parse exact whole tokens with optional grouping or decimal scale", () => {
  for (const [text, n] of [[" 128000 ", 128000], ["1,050,000", 1050000], ["872k", 872000],
    ["1.05M", 1050000], ["1.001K", 1001], ["0.000001m", 1]]) {
    assert.equal(parseTokens(text), n, text)
  }
  for (const text of [null, 123, "", "0", "-1", "+2", "0K", "1e5", "1.2", "1.0001K",
    "0.0000001M", "12,34", "1234,567", "1,000K", "2 k", "9KB", "9007199254740992"]) {
    assert.equal(parseTokens(text), null, String(text))
  }
})

test("formatted tokens are exact and round-trip", () => {
  assert.equal(formatTokens(872000), "872K")
  assert.equal(formatTokens(1050000), "1.05M")
  assert.equal(formatTokens(1048576), "1,048,576")
  for (const n of [1, 999, 1000, 1001, 999999, 1000000, 1000001, Number.MAX_SAFE_INTEGER]) {
    assert.equal(parseTokens(formatTokens(n)), n)
  }
})
