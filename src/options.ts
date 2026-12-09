import type { BridgeOptions } from "./bridge.js";

/** Plugin options from opencode.json: { "session_name": "...", "db_path": "..." }. */
export function bridgeOptions(raw: Record<string, unknown> | undefined, directory: string): BridgeOptions {
  const pick = (key: string): string | undefined => {
    const value = raw?.[key];
    return typeof value === "string" && value !== "" ? value : undefined;
  };
  return {
    session_name: pick("session_name"),
    db_path: pick("db_path"),
    project_path: directory,
  };
}
