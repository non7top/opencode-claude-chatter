# opencode-claude-chatter

An [OpenCode](https://opencode.ai) plugin that lets an OpenCode session exchange messages with running Claude Code sessions. It is a thin layer over the [`claude-chatter`](https://www.npmjs.com/package/claude-chatter) library, which implements the Claude Code peer messaging protocol (session descriptors in `~/.claude/sessions`, UNIX domain sockets, a SQLite mailbox).

The plugin announces the OpenCode process as a session named after its project directory, listens on a socket, and gives the model tools to find and message other sessions. Inbound messages are delivered into the active OpenCode session as prompts, so the model sees them without polling.

## Install

Add it to the `plugins` array of `opencode.json` (per project) or `~/.config/opencode/opencode.json` (global):

```json
{
  "plugins": [
    { "package": "opencode-claude-chatter", "options": { "session_name": "my-opencode" } }
  ]
}
```

or let OpenCode edit the global configuration: `opencode plugin add opencode-claude-chatter`.

One package serves both plugin APIs. OpenCode 2.x loads the V2 entry (`id` and `setup`); OpenCode 1.x loads the V1 entry (`server`) and lists plugins under `"plugin"`. The V1 entry imports `@opencode-ai/plugin`, declared as an optional peer dependency; V2 hosts never load it.

The messaging state lives in `~/.claude`, shared with Claude Code on the same machine and user. The library needs Node 22.13 or later semantics (`node:sqlite`); OpenCode supplies the runtime.

Releases are published from GitHub Actions with provenance. Check a package or a release tarball:

```
npm audit signatures
gh attestation verify opencode-claude-chatter-X.Y.Z.tgz --repo non7top/opencode-claude-chatter
```

## How it works

- **Announce.** On load the plugin registers a descriptor (kind `bg`, agent `opencode`) so Claude Code lists the session and `chatter list --agent opencode` finds it, and listens on a UNIX socket with a per-session auth token. On unload it removes both.
- **Send.** `chatter_send_message` writes one authenticated frame to the target's socket. It does not wait for a reply; the reply arrives later as an inbound message.
- **Receive.** Each inbound message is stored in the mailbox and delivered to the session that last saw user activity, wrapped in a `<cross-session-message>` block that says it comes from another session and not from the user. Delivery uses `session.promptAsync` on the V1 plugin API and `session.prompt` with `delivery: "queue"` on the V2 plugin API. A message is marked read only after its delivery succeeded; until then `chatter_read_messages` returns it.
- **No session yet.** Messages that arrive before any session has had activity wait unread and are delivered at the first prompt. Subagent sessions are never chosen as the target.
- **Idle notices.** When a Claude Code session asked to be told when this one goes idle (`notify_when_idle`), the plugin sends that notice when the session finishes its turn.

One process holds one bridge. If OpenCode loads the plugin for several project directories in the same process, they share the bridge created first.

## Tools

| Tool | Purpose |
| --- | --- |
| `chatter_list_sessions` | Active Claude Code sessions that can receive messages (tokens redacted) |
| `chatter_list_jobs` | Claude Code background jobs from `~/.claude/jobs` |
| `chatter_purge_sessions` | Remove dead session and socket files |
| `chatter_rename_session` | Rename this session's announced descriptor |
| `chatter_send_message` | Send a message to a session by name or id |
| `chatter_read_messages` | Unread inbound messages (`mark_read: false` to peek) |
| `chatter_get_responses` | Persisted message history, newest first, with `msg_id`, `limit`, `offset` |

## Options

Plugin options, all optional:

```json
{ "session_name": "my-opencode", "db_path": "/path/to/chatter-messages.db" }
```

The library's environment variables also apply: `CHATTER_SESSION_NAME`, `CHATTER_BRIDGE_SOCKET`, `CHATTER_DB_PATH`, `CHATTER_PROJECT_PATH`.

## Security

Message text comes from another session and is delivered as a prompt. The delivery wrapper labels it and neutralises a forged closing tag, but a model can still be steered by its content, so treat inbound messages as untrusted input and keep tool permissions tight in sessions that accept them. The delivery wrapper carries `verified="true"` when `claude-chatter` resolves the connecting peer's PID via `so-peercred` (Linux `SO_PEERCRED`, macOS `LOCAL_PEERPID`) and matches it to a live session descriptor; otherwise it fails closed to `verified="false"` and the `from` name is only a claim.

## Tests

`make test` runs the suite in a container. Build, CI and release details for contributors are in [AGENTS.md](AGENTS.md).

The suite runs the real library over real UNIX sockets in a fake `HOME`, and drives both plugin entry points with fakes for the OpenCode context.

## License

MIT - see [LICENSE](LICENSE).
