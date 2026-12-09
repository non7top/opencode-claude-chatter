import type { Plugin } from "@opencode-ai/plugin";
import { acquireBridge, releaseBridge, TOOLS } from "./bridge.js";
import { bridgeOptions } from "./options.js";

/** V1 plugin API (@opencode-ai/plugin): messages go in through session.promptAsync. */
export const server: Plugin = async (input, options) => {
  const { tool } = await import("@opencode-ai/plugin");
  const z = tool.schema;

  const bridge = acquireBridge(bridgeOptions(options, input.directory), async (sessionID, text) => {
    const res = await input.client.session.promptAsync({
      path: { id: sessionID },
      body: { parts: [{ type: "text", text }] },
    });
    if (res.error) throw new Error(`promptAsync failed: ${JSON.stringify(res.error)}`);
  });

  const tools: Record<string, ReturnType<typeof tool>> = {};
  for (const spec of TOOLS) {
    const args: Record<string, any> = {};
    for (const param of spec.params) {
      const base = param.type === "boolean" ? z.boolean() : param.type === "integer" ? z.number().int() : z.string();
      const field = base.describe(param.description);
      args[param.name] = param.required ? field : field.optional();
    }
    tools[spec.name] = tool({
      description: spec.description,
      args,
      async execute(values, context) {
        bridge.setActiveSession(context.sessionID);
        return bridge.run(spec.name, values as Record<string, unknown>);
      },
    });
  }

  return {
    tool: tools,
    "chat.message": async (message) => {
      bridge.setActiveSession(message.sessionID);
    },
    event: async ({ event }) => {
      if (event.type === "session.created" && event.properties.info.parentID) {
        bridge.noteChild(event.properties.info.id);
      } else if (event.type === "session.deleted") {
        bridge.clearSession(event.properties.info.id);
      } else if (event.type === "session.idle" && !bridge.isChild(event.properties.sessionID)) {
        await bridge.publishIdle("turn ended");
      }
    },
    dispose: async () => {
      await releaseBridge(bridge);
    },
  };
};
