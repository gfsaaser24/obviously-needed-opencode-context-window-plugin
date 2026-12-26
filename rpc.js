import { Rpc } from "@opencode/plugin/rpc"

const id = { type: "string", minLength: 1, maxLength: 1024 }
const model = { providerID: id, modelID: id }
const request = { ...model, value: { type: "string", minLength: 1, maxLength: 32 } }
const method = (properties, required = Object.keys(properties)) => ({
  input: { type: "object", properties, required, additionalProperties: false },
  output: { type: "object" },
})

export const rpc = Rpc.define({
  id: "obviously-needed-opencode-context-window-plugin",
  methods: {
    inspect: method({ ...model, refresh: { type: "boolean" } }, Object.keys(model)),
    preview: method(request),
    apply: method({ ...request, expected: { type: "integer", minimum: 1 } }),
    compact: method({ ...model, sessionID: id }),
  },
  events: {},
})
