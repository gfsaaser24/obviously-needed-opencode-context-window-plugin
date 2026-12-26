// Storage is shared by the plugin's locations. Keep one numeric entry per
// model so updates to two different models cannot overwrite each other.
const prefix = "input-window/v1/"
const key = (providerID, modelID) => prefix + JSON.stringify([providerID, modelID])
const positive = n => Number.isSafeInteger(n) && n > 0

export function inputWindow(limit) {
  if (!limit) return null
  if (positive(limit.context) && positive(limit.input)) return Math.min(limit.input, limit.context)
  return positive(limit.input) ? limit.input : positive(limit.context) ? limit.context : null
}

export async function createWindows(ctx) {
  const selected = new Map()
  const sources = new Map()
  let after
  do {
    const page = await ctx.storage.scan({ prefix, ...(after ? { after } : {}), limit: 100 })
    for (const { key, value } of page.entries) if (positive(value)) selected.set(key, value)
    after = page.next
  } while (after)

  await ctx.model.transform(editor => {
    sources.clear()
    for (const model of editor.list()) {
      const id = key(model.providerID, model.id)
      const original = editor.provider.get(model.providerID)?.models.get(model.id)?.limit
      const { context, input } = original ?? model.limit ?? {}
      const source = { context, input }
      sources.set(id, source)
      const ceiling = inputWindow(source)
      const tokens = selected.get(id)
      if (!tokens || !ceiling) continue
      // Provider limits can shrink between sessions. Never recreate a model
      // that disappeared, or extend it beyond its current catalog entry.
      const size = Math.min(ceiling, tokens)
      editor.update(model.providerID, model.id, draft => {
        const limit = { ...draft.limit, input: size }
        if (limit.context && size > limit.context) limit.context = context || size
        draft.limit = limit
      })
    }
  })

  const lookup = async ref => (await ctx.model.list()).data.find(
    model => model.providerID === ref.providerID && model.id === ref.modelID && model.enabled !== false,
  )
  function remember(id, value) {
    if (positive(value)) selected.set(id, value)
    else selected.delete(id)
  }

  // A model reload rebuilds the catalog in this location. A fresh read also
  // picks up changes made in another project since this one was opened.
  async function read(ref, refresh = false) {
    const id = key(ref.providerID, ref.modelID)
    const value = await ctx.storage.get(id)
    const saved = positive(value) ? value : undefined
    if (refresh || saved !== selected.get(id)) {
      remember(id, saved)
      await ctx.model.reload()
    }
    const model = await lookup(ref)
    return { model, source: sources.get(id) }
  }

  async function save(ref, tokens) {
    const id = key(ref.providerID, ref.modelID)
    const previous = selected.get(id)
    const original = inputWindow(sources.get(id))
    if (!positive(tokens) || !original || tokens > original) return false
    if (inputWindow((await lookup(ref))?.limit) !== ref.expected) return false
    if (previous === tokens) return ref.expected === tokens

    // Verify the host's *effective* limit before persisting a preference.
    // Explicit project or user config can have higher priority.
    remember(id, tokens)
    let committed = false
    try {
      await ctx.model.reload()
      if (inputWindow((await lookup(ref))?.limit) !== tokens) return false
      const stored = await ctx.storage.get(id)
      if ((positive(stored) ? stored : undefined) !== previous) return false
      await ctx.storage.set(id, tokens)
      committed = true
      return true
    } finally {
      if (!committed) {
        remember(id, previous)
        await ctx.model.reload()
      }
    }
  }

  // Serialize reads with changes so an update event cannot reload a partially
  // applied preference while storage is still being written.
  let queue = Promise.resolve()
  function run(fn) {
    const task = queue.then(fn)
    queue = task.catch(() => {})
    return task
  }
  return { read: (ref, refresh) => run(() => read(ref, refresh)), save: (ref, n) => run(() => save(ref, n)) }
}
