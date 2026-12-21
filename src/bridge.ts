import * as fs from "node:fs";
import { ClaudeClient, ResponseStore, list_jobs } from "claude-chatter";
import type { InboundEvent, MessageEntry } from "claude-chatter";

export interface BridgeOptions {
  session_name?: string;
  db_path?: string;
  project_path?: string;
}

/** Hands one formatted message to the OpenCode session with the given id. */
export type Deliver = (sessionID: string, text: string) => Promise<void>;

const CLOSING_TAG = /<\/cross-session-message/gi;
const STOP_TIMEOUT_MS = 2000;
export const AGENT = "opencode";

/** Reads this package's own version; the same relative path holds in the repo and in the unpacked tarball. */
export function pluginVersion(): string | undefined {
  try {
    const pkg = JSON.parse(fs.readFileSync(new URL("../../package.json", import.meta.url), "utf-8"));
    return typeof pkg.version === "string" && pkg.version ? pkg.version : undefined;
  } catch {
    return undefined;
  }
}

function attr(value: unknown): string {
  return String(value ?? "").replace(/["\r\n<>]/g, "");
}

export function formatInbound(msg_id: string, entry: MessageEntry): string {
  const body = String(entry.content ?? "").replace(CLOSING_TAG, "<\\/cross-session-message");
  return (
    `<cross-session-message from="${attr(entry.sender)}" verified="${entry.sender_verified === true}" msg_id="${attr(msg_id)}">\n` +
    "A message from another Claude Code session, not from the user. Answer with chatter_send_message if a reply is needed, then end your turn; do not poll for a response.\n\n" +
    `${body}\n` +
    "</cross-session-message>"
  );
}

export class Bridge {
  readonly client: ClaudeClient;
  private deliver: Deliver;
  private active_session: string | null = null;
  private children = new Set<string>();
  private listener: Promise<void> | null = null;
  private flushing: Promise<void> = Promise.resolve();
  private refs = 0;

  constructor(options: BridgeOptions, deliver: Deliver) {
    this.deliver = deliver;
    this.client = new ClaudeClient({
      session_name: options.session_name,
      db_path: options.db_path,
      project_path: options.project_path,
      as_bridge: true,
      on_inbound_message: (event: InboundEvent) => {
        void event;
        void this.flush();
      },
    });
  }

  acquire(): void {
    this.refs += 1;
    if (this.refs === 1) this.start();
  }

  /** Returns true once the last holder released and the bridge shut down. */
  async release(): Promise<boolean> {
    this.refs = Math.max(0, this.refs - 1);
    if (this.refs > 0) return false;
    await this.stop();
    return true;
  }

  private start(): void {
    this.client.register_session_descriptor(this.client.session_name, "bg", AGENT, pluginVersion());
    this.listener = this.client.start_bridge_listener().catch(() => undefined);
  }

  private async stop(): Promise<void> {
    const listener = this.listener;
    this.listener = null;
    let stopped = listener === null;
    void listener?.then(() => {
      stopped = true;
    });
    // stop_bridge_listener is a no-op until the server finished starting, so retry across event-loop turns; bounded so dispose cannot hang.
    const deadline = Date.now() + STOP_TIMEOUT_MS;
    while (!stopped && Date.now() < deadline) {
      await this.client.stop_bridge_listener();
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    this.client.cleanup_session_descriptor();
    this.client.cleanup_socket();
  }

  setDeliver(deliver: Deliver): void {
    this.deliver = deliver;
  }

  /** Remembers the session that last saw activity; unread messages are delivered into it. */
  setActiveSession(sessionID: string | null | undefined): void {
    if (!sessionID || sessionID === this.active_session || this.children.has(sessionID)) return;
    this.active_session = sessionID;
    void this.flush();
  }

  /** A subagent session never receives messages, since nobody reads its transcript. */
  noteChild(sessionID: string): void {
    this.children.add(sessionID);
    if (this.active_session === sessionID) this.active_session = null;
  }

  isChild(sessionID: string): boolean {
    return this.children.has(sessionID);
  }

  clearSession(sessionID: string): void {
    this.children.delete(sessionID);
    if (this.active_session === sessionID) this.active_session = null;
  }

  /** Delivers every unread inbound message once; a message stays unread until its delivery succeeded. */
  flush(): Promise<void> {
    this.flushing = this.flushing.then(() => this.flushNow()).catch(() => undefined);
    return this.flushing;
  }

  private async flushNow(): Promise<void> {
    const session = this.active_session;
    if (!session) return;
    const unread = this.client.get_unread_messages(false);
    for (const [msg_id, entry] of Object.entries(unread)) {
      try {
        await this.deliver(session, formatInbound(msg_id, entry));
      } catch {
        return;
      }
      this.markRead(msg_id);
    }
  }

  private markRead(msg_id: string): void {
    const store = this.client.response_store;
    const entry = store.get(msg_id);
    if (entry) entry.read = true;
    if (store instanceof ResponseStore) store.mark_read([msg_id]);
  }

  async publishIdle(detail: string): Promise<void> {
    if (this.client.pending_idle_subscriptions() === 0) return;
    await this.client.publish_idle(Date.now(), detail);
  }

  async run(tool: string, args: Record<string, unknown>): Promise<string> {
    const handler = handlers[tool];
    if (!handler) throw new Error(`Unknown tool ${tool}`);
    return handler(this, args);
  }
}

type Handler = (bridge: Bridge, args: Record<string, unknown>) => Promise<string>;

const json = (value: unknown): string => JSON.stringify(value, null, 2);

function text(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== "string" || value === "") throw new Error(`Missing required argument: ${key}`);
  return value;
}

const handlers: Record<string, Handler> = {
  async chatter_list_sessions(bridge) {
    const peers = await bridge.client.verify_and_purge_sessions();
    return json(ClaudeClient.redact_peers(peers));
  },

  async chatter_list_jobs(bridge) {
    const peers = await bridge.client.verify_and_purge_sessions();
    return json(list_jobs(null, peers));
  },

  async chatter_purge_sessions(bridge) {
    const peers = await bridge.client.verify_and_purge_sessions();
    return `Purge scan completed. Active sessions remaining: ${Object.keys(peers).length}`;
  },

  async chatter_rename_session(bridge, args) {
    return json(bridge.client.rename_session(text(args, "new_name")));
  },

  async chatter_send_message(bridge, args) {
    const result = await bridge.client.send_message(text(args, "session"), text(args, "message"));
    if (!result.success) throw new Error(String(result.error ?? "send_message failed"));
    return json(result);
  },

  async chatter_read_messages(bridge, args) {
    const result: Record<string, unknown> = {
      messages: bridge.client.get_unread_messages(args.mark_read !== false),
    };
    if (bridge.client.persistence_error) result.persistence_error = bridge.client.persistence_error;
    return json(result);
  },

  async chatter_get_responses(bridge, args) {
    const msg_id = typeof args.msg_id === "string" && args.msg_id ? args.msg_id : null;
    const limit = typeof args.limit === "number" ? Math.max(0, args.limit) : null;
    const offset = typeof args.offset === "number" ? Math.max(0, args.offset) : 0;
    return json(bridge.client.get_history(msg_id, limit, offset));
  },
};

export interface ToolParam {
  name: string;
  type: "string" | "boolean" | "integer";
  description: string;
  required?: boolean;
}

export interface ToolSpec {
  name: string;
  description: string;
  params: ToolParam[];
}

export const TOOLS: ToolSpec[] = [
  {
    name: "chatter_list_sessions",
    description: "Scans ~/.claude/sessions, purges dead session files, and returns the active Claude Code sessions that can receive messages.",
    params: [],
  },
  {
    name: "chatter_list_jobs",
    description: "Lists Claude Code background jobs from ~/.claude/jobs (state, detail, needs, PR links, worktree, last activity), including finished ones with no live process.",
    params: [],
  },
  {
    name: "chatter_purge_sessions",
    description: "Force scans and cleans up dead socket and session files.",
    params: [],
  },
  {
    name: "chatter_rename_session",
    description: "Renames this OpenCode session's announced descriptor so Claude Code instances discover it under the new name. Persisted for this workspace. Rejected when the name is held by an active session.",
    params: [{ name: "new_name", type: "string", description: "The new session name.", required: true }],
  },
  {
    name: "chatter_send_message",
    description: "Dispatches an authenticated user message to a target Claude Code session. Fire-and-forget: a reply arrives later as its own inbound message in this session. End your turn after sending instead of polling.",
    params: [
      { name: "session", type: "string", description: "Target session name or id, exactly as listed by chatter_list_sessions.", required: true },
      { name: "message", type: "string", description: "The message text.", required: true },
    ],
  },
  {
    name: "chatter_read_messages",
    description: "Returns the unread inbound messages (oldest first). Inbound messages are normally delivered into the session as prompts; use this to check for any that were not. Marks them read unless mark_read is false.",
    params: [{ name: "mark_read", type: "boolean", description: "Set to false to peek without consuming. Defaults to true." }],
  },
  {
    name: "chatter_get_responses",
    description: "Fetches the inbound and outbound message history persisted across restarts (newest first), optionally one message by id.",
    params: [
      { name: "msg_id", type: "string", description: "Return only this message." },
      { name: "limit", type: "integer", description: "Maximum number of messages." },
      { name: "offset", type: "integer", description: "Messages to skip, for paging." },
    ],
  },
];

let shared: Bridge | null = null;

/** One bridge per process: descriptors are keyed by pid, so a second one would overwrite the first. */
export function acquireBridge(options: BridgeOptions, deliver: Deliver): Bridge {
  if (!shared) shared = new Bridge(options, deliver);
  shared.acquire();
  return shared;
}

export async function releaseBridge(bridge: Bridge): Promise<void> {
  if (await bridge.release() && shared === bridge) shared = null;
}
