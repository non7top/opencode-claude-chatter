import type { Plugin } from "@opencode/plugin";
import { acquireBridge, releaseBridge, TOOLS } from "./bridge.js";
import { bridgeOptions } from "./options.js";

/** V2 plugin API (@opencode/plugin): messages go in through session.prompt, queued behind the running turn. */
export const v2: Plugin.Plugin = {
  id: "opencode-claude-chatter",
  async setup(ctx) {
    const bridge = acquireBridge(
      bridgeOptions(ctx.options as Record<string, unknown>, ctx.location.directory),
      async (sessionID, text) => {
        await ctx.session.prompt({
          sessionID,
          text,
          delivery: "queue",
          metadata: { source: "claude-chatter" },
        });
      },
    );

    const registration = await ctx.tool.transform((editor) => {
      for (const spec of TOOLS) {
        const properties: Record<string, { type: string; description: string }> = {};
        for (const param of spec.params) {
          properties[param.name] = { type: param.type, description: param.description };
        }
        editor.add({
          name: spec.name,
          description: spec.description,
          input: {
            type: "object",
            properties,
            required: spec.params.filter((p) => p.required).map((p) => p.name),
            additionalProperties: false,
          },
          async execute(input, context) {
            bridge.setActiveSession(context.sessionID);
            return { content: await bridge.run(spec.name, input as Record<string, unknown>) };
          },
        });
      }
    });

    const hooks = [
      await ctx.session.hook("prompt", (event) => {
        bridge.setActiveSession(event.sessionID);
      }),
      await ctx.session.hook("experimental.idle", async (event) => {
        if (!bridge.isChild(event.sessionID)) await bridge.publishIdle("turn ended");
      }),
    ];

    return async () => {
      for (const hook of hooks) await hook.dispose();
      await registration.dispose();
      await releaseBridge(bridge);
    };
  },
};
