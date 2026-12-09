# opencode-claude-chatter

OpenCode plugin that bridges an OpenCode session to Claude Code peer messaging, published to npm as `opencode-claude-chatter`. It wraps the `claude-chatter` npm library (a TypeScript port of the Python package); it does not reimplement the protocol. The README is for users of the package; process for contributors and agents lives here.

## Rules for the code

- Protocol, sockets, descriptors and the mailbox belong to `claude-chatter`. Fix library bugs in `non7top/claude-chatter-ts`; work around them here only when the plugin must not hang or lose messages meanwhile, and say so in the commit.
- One package serves two OpenCode plugin APIs from a single default export (`{ id, setup, server }`). Keep named exports out of `src/index.ts`: older loaders call every exported function as a plugin.
- V1 (`@opencode-ai/plugin`) and V2 (`@opencode/plugin`) are imported as types only, except the lazy `import("@opencode-ai/plugin")` inside the V1 `server` function. A V2 host must never load the V1 package.
- Everything shared lives in `src/bridge.ts` (delivery, idle notices, the tool table). `src/v1.ts` and `src/v2.ts` only translate between that and the host API.
- A message is marked read only after its delivery succeeded. Delivery text is untrusted input from another session: keep it wrapped and labelled in `formatInbound`.
- The package ships `dist/src` only (`files` in `package.json`).

## Layout

| What | Where |
|---|---|
| Shared bridge, tool table, delivery formatting | `src/bridge.ts` |
| V1 and V2 adapters, option parsing, default export | `src/v1.ts`, `src/v2.ts`, `src/options.ts`, `src/index.ts` |
| Tests (`node:test`, compiled to `dist/tests`) | `tests/plugin.test.ts` |
| Tarball content and entry-point load check | `scripts/check-package.sh` |
| Build image, compose file, entry points | `Dockerfile`, `docker-compose.yml`, `Makefile` |

`dist/` and `pack/` are generated and git-ignored.

## Build, test, package

Everything runs in a throwaway non-root container with networking off. Do not install Node or run npm on the host for these.

```
make build      # image with the dev dependencies (baked in at /node_modules)
make lint       # tsc --noEmit
make test       # tsc, then node --test over dist/tests
make package    # npm pack into pack/, then check-package.sh
```

`NODE_VERSION` (default 26) picks the Node major; CI runs only 26, so the `engines` floor (Node 22.13) is not tested. Each test gets its own fake `HOME`, so nothing touches the real `~/.claude`.

`make package` fails unless the tarball holds the compiled plugin and no sources or tests, and it unpacks the tarball to load the entry point and check its shape. The container has no network, so `claude-chatter` resolves from the image's `/node_modules` instead of a registry install.

The plugin type packages (`@opencode-ai/plugin`, `@opencode/plugin`) are dev dependencies for types only. `@opencode/plugin` is pinned to the OpenCode major the plugin is checked against. Tests drive both entry points with fakes. To check a change against the real host, install the packed tarball into a scratch directory, point a scratch `HOME` at an `opencode.json` that lists it, run `opencode serve` on a spare port and read the session through `/api/session`. Do not use the managed `opencode service`: it may already be running for the user.

## Commits, PRs, CI

- Conventional Commits; the scope names the area (`fix(bridge):`), never the product. Dependabot uses `deps`.
- Merge commits only, and a PR is required on `master`. release-please reads every commit that lands, so each one must conform; CI checks the PR title and every commit.
- Workflows in `.github/workflows`: `build` (Node 26: lint, test, package), `pre-commit` (config plus PR title), `lint` (shared actionlint), `conventional-commits`, `release-please`, `release-please-preview` (forecast and `RELEASE` label), `release`.
- Repo settings are declarative in `.github/repo-config.json`; `gh repo-config push --dry-run` printing "No changes" is the drift check.
- Test a workflow with `act` on a throwaway copy of the repo, never with `--bind` on the working tree: the checkout step can delete the tree. Jobs that attest, sign or publish need real OIDC and only run on GitHub.

## Releasing

release-please opens a release PR from the commits; merging it tags `vX.Y.Z` and updates the version in `package.json` and the manifest (do not edit those by hand). `release.yml` then builds the tarball, attests and signs it, attaches it to the GitHub release, and publishes to npm with trusted publishing: no token, provenance is automatic.

One-time npm setup, in this order:

1. Publish the current version by hand from a logged-in shell: `make package`, then `npm publish ./pack/opencode-claude-chatter-<version>.tgz --access public`. A trusted publisher cannot be added before the package exists. Keep `.release-please-manifest.json` at that version.
2. Add a GitHub Actions trusted publisher: `npm trust github opencode-claude-chatter --file release.yml --repo non7top/opencode-claude-chatter --env npm --allow-publish`, or on npmjs.com under package settings (user `non7top`, workflow `release.yml`, environment `npm`). `npm trust list opencode-claude-chatter` shows it.
3. Merge the first release PR within 2 days; an unused trusted publisher expires and has to be recreated.
4. Optionally set the package to require 2FA and disallow tokens.

npm matches the workflow file name and the environment. Renaming `release.yml` or the `npm` environment breaks publishing until the trusted publisher is updated. Trusted publishing needs npm 11.5.1+ and Node 22.14+ on a GitHub-hosted runner, and `id-token: write` on the job. Publish a tarball with a leading `./`: without it npm reads `pack/x.tgz` as a GitHub `owner/repo` and fails.

Check a release: `gh attestation verify opencode-claude-chatter-X.Y.Z.tgz --repo non7top/opencode-claude-chatter` and `npm audit signatures`. A failed upload is repaired by running `release.yml` with `workflow_dispatch` and the tag, not by editing the release by hand.
