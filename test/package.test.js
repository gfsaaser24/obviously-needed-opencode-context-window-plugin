import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import plugin from "../server.js"
import { rpc } from "../rpc.js"

const read = file => readFileSync(new URL(`../${file}`, import.meta.url), "utf8")
const pkg = JSON.parse(read("package.json"))

test("OpenCode can import the server and its RPC contract through the package exports", async () => {
  assert.equal((await import(pkg.name)).default, plugin)
  assert.equal((await import(`${pkg.name}/rpc`)).rpc, rpc)
  assert.equal(plugin.id, pkg.name)
  assert.equal(rpc.id, plugin.id)
  assert.equal(typeof plugin.setup, "function")
  assert.deepEqual(Object.keys(rpc.methods).sort(), ["apply", "compact", "inspect", "preview"])
})

test("the desktop entry matches the package name, version and permission scope", () => {
  assert.equal(pkg.exports["./gui-experimental"], "./gui/plugin.toml")
  assert.ok(pkg.files.includes("gui"))
  const manifest = read("gui/plugin.toml")
  const field = name => manifest.match(new RegExp(`^${name} = "([^"]+)"$`, "m"))?.[1]
  assert.equal(field("id"), pkg.name)
  assert.equal(field("version"), pkg.version)
  assert.equal(field("contract"), "1.22")
  assert.match(manifest, /^capabilities = \["server-rpc"\]$/m)
  assert.ok(read("README.md").startsWith(`# ${field("name")}\n`))
  assert.match(read(`gui/${field("entry")}`), /at: "composer\.toolbar"/)
})
