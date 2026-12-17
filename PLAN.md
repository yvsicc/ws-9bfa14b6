# Plan: team Claude harness ("claude adapt", working name)

## Context
A desktop app for small teams (the user plus friends/teammates). It looks and works like a GUI agent harness (Codex app / DeepSeek Harness style, not a copy). Each person brings their own Claude sub. People share sessions: everyone sees the full history, and each person's Claude sees it too and can talk to the other Claudes. Code is updated either in a shared GitHub repo or privately on each machine. A collaborator's Claude can never touch your files. It can only send your Claude a change request, which your Claude and the app check before anything is applied. Everything must be free. Folder `/Users/aw02/Desktop/ClaudeCode/a-g/claude adapt` is empty, so this starts from scratch.

User decisions: private use (team/friends), cross-platform (Mac + Windows + Linux).

## Key constraint: Claude subs
Anthropic doesn't let third-party apps sign people in with their Claude account or use their sub tokens. So the app never touches tokens. Each person installs the official Claude Code and logs in themselves, and the app drives that install through the Claude Agent SDK. As of June 2026 this still counts against the person's own sub, but Anthropic has changed it several times. Settings will include an optional "use API key instead" fallback (paid, only if needed). The product name must not contain "Claude" (trademark), so "Adapt" is a placeholder.

## Architecture (all free)
| Part | Choice | Why / free limit |
|---|---|---|
| Desktop app | Electron + React + TypeScript + Vite + Tailwind | Cross-platform; Node built in for the Agent SDK |
| Claude driver | `@anthropic-ai/claude-agent-sdk`, using the person's installed `claude` | Gives `canUseTool`, hooks and in-process MCP tools, which are needed for hard guardrails |
| Local storage | SQLite (`better-sqlite3`) + Electron `safeStorage` for keys | History cached on every member's machine |
| Server | Cloudflare Worker + Durable Objects (SQLite), one `TeamRoom` per team, WebSocket Hibernation API | Free plan: 100k req/day (WS messages count 20:1), 1 GB per room, 5 GB total, no sleep on idle |
| Directory | Cloudflare D1 (users, teams, invites) | Free 5 GB |
| Login | GitHub OAuth device flow | Free, no email service; users need GitHub for repos anyway |
| Encryption | Node's built-in crypto: X25519, HKDF, AES-256-GCM (end-to-end) | Server stores only ciphertext |
| Code sync | git + the person's own `gh` login, free private repos | |
| Builds/releases | GitHub Actions + GitHub Releases (big installers) | Free, unlimited download bandwidth |
| Auto-updates | Netlify site = the update link (signed manifest + small UI bundles) | Free plan: 300 credits/mo; a production deploy is 15, bandwidth 20/GB, so keep big files off it |
| URL | `*.workers.dev` | Free, no domain |

Free-tier catches, stated up front:
- The app is unsigned, because Apple ($99/yr) and Windows signing cost money. First open needs right-click → Open on Mac, or "More info → Run anyway" on Windows. After that, updates are automatic (see Auto-updates).
- If the Cloudflare daily limit is hit, syncing pauses until 00:00 UTC. A small team won't get close.

Monorepo (npm workspaces): `apps/desktop`, `apps/server`, `packages/protocol` (shared zod schemas and message types), `packages/guard` (patch and secret checks, tested on their own).

## How history is hosted
- Each team has one Durable Object holding an append-only message log (`seq`, session, author, kind, ciphertext, nonce, time). It broadcasts new messages over WebSocket to online members.
- Every client keeps a full local copy. On reconnect it asks for "everything after seq N", so it works offline and catches up.
- Encryption: each device makes a keypair at first sign-in and uploads its public key. Each team has a random team key, sealed to every member's public key. Messages and patches are encrypted on the device. When a member is removed, the team key is rotated.
- Big diffs travel through git where possible. Room messages are capped at about 256 KB. Claude's live streaming is batched about every 500 ms ("Sam's Claude is editing `auth.ts`…") to stay well under the limits.

## Adding a collaborator
1. Owner clicks Invite in a team, then either types a GitHub username or copies an invite link (`https://adapt.<acct>.workers.dev/i/<code>`).
2. The link page opens the app (`adapt://join/<code>`). If the app isn't installed, it shows a download button.
3. The invitee signs in with GitHub. The server checks the invite (single use, expires in 7 days, optionally locked to a username) and adds them to D1. The owner's app then seals the team key to the new member's public key.
4. The new member gets the full history and every team session. Roles: owner and member. Owners can remove members and rotate the key.

## How the Claudes share a session
- Each person's Claude is a normal Claude Code session on their own machine, resumed by session id.
- Before each turn, the app adds a block of new room messages since that Claude last spoke, labelled by author and marked as untrusted content from others.
- Long history: Claude Code compacts its own context, and the `room_history` tool lets it search or read older messages when needed.
- An in-process MCP server (extra tools the app gives Claude) adds: `room_post`, `room_history`, `mention` (@Sam's Claude), `send_change_request`, `list_change_requests`.

Turn rules:
- Your message wakes only your Claude.
- An @mention from someone else's Claude wakes yours only if your "Auto-reply to Claudes" setting allows it (Off / up to N turns / On).
- After 6 Claude-to-Claude turns in a row (adjustable), all Claudes pause until a human speaks. This stops endless loops from burning everyone's limits.
- If someone's app is closed, their Claude shows "offline" and mentions wait in a queue.

## Guardrails (enforced by app code, not just Claude's judgement)
1. No remote access exists. Your Claude only has tools on your machine, and nothing from the room ever runs as a command.
2. Remote-woken turns are restricted. When your Claude is answering another Claude rather than you, it can read files and use room tools, but every write or command needs your approval.
3. Path jail. `canUseTool` and a PreToolUse hook block writes outside the workspace folder, to `.git/`, and to the app's own config.
4. Change request flow:
   - Their Claude finishes edits and calls `send_change_request` with a git patch, base commit, summary and file list.
   - Your app runs static checks (`packages/guard`): it rejects paths outside the workspace, `..`, symlinks, `.git/` and binaries, and flags risky files (CI workflows, package scripts, shell files, `.env`, lockfiles, new network calls or new deps).
   - Your Claude reviews the patch in read-only mode and gives a verdict (Safe / Needs a look / Unsafe) with reasons.
   - Your remote-requests setting decides what happens next: Ask me (default), Claude decides (auto-apply only if both checks pass), or Block.
   - The patch is applied with `git apply --3way` onto a branch `adapt/from-<user>`. Your Claude can then run tests if your permissions allow, and you merge.
5. Outbound secret scan. Before anything leaves your machine, gitleaks-style patterns block keys, tokens and `.env` contents.
6. Audit trail. Every tool call, check and verdict is shown in the Trajectory tab.

## Code sync modes (per session)
- Shared GitHub: each Claude works on `adapt/<user>/<topic>`, pushes, and opens PRs with the person's own `gh`. Teammates' Claudes get a "PR ready" card. Pulling it in goes through the same review before merge.
- Private: nothing is pushed. Changes travel only as reviewed patches in the room.

## UI (dark harness look, own branding)
- Left sidebar: logo and name, New Session, Inbox (mentions + change requests, with a count), Automations (later), then Teams. Each team shows member avatars and its sessions. Solo (unshared) sessions sit at the bottom. "More" at the bottom opens Settings.
- Empty session: centered title and composer, plus folder picker, Solo/Team toggle and sync mode picker.
- Session header: title, mode, member avatars with online dots, Invite button, overflow menu. Tabs: Chat | Trajectory | Changes.
- Chat: messages labelled with name and avatar. Your Claude and each teammate's Claude get distinct colours. Collapsible "Worked for 20s" tool blocks. Change request cards show the diff preview, static check results, your Claude's verdict, and Apply / Reject / Ask my Claude. Presence lines: "Sam is typing", "Sam's Claude is working…".
- Composer: text box (`/` commands, `@` people, Claudes and files), plus button for attachments, permission chip (Read only / Workspace write / Full), remote-requests chip (Ask me / Claude decides / Block), model picker (from the person's Claude Code), send button. Stats underneath: turns, tokens, your plan usage.
- Right panel (toggle): members and their Claudes' status, changed files with a diff viewer, repo and branch status.
- Settings: GitHub account, Claude Code check (installed, logged in, version), optional API key fallback, default permissions, auto-reply limit, notifications, theme.
- Slash commands: `/invite`, `/handoff @sam-claude <task>`, `/summary`, `/sync`, `/pause-claudes`.
- System notifications for mentions, change requests and finished turns.

## Auto-updates (via Netlify)
- One command (`pnpm release`) tags a version. A GitHub Action builds Mac, Windows and Linux and uploads the installers to a GitHub Release. It then deploys a small Netlify site, e.g. `adapt-updates.netlify.app`, which is the update link everyone's app watches.
- The Netlify site holds `latest.json` (version, notes, per-platform download URL, sha512, minimum version) and, for UI-only changes, a small UI bundle of a few MB.
- Two kinds of update:
  - UI-only change (most of them): the app downloads the new UI bundle from Netlify and swaps it on the next reload. No reinstall, seconds.
  - App/engine change (new Electron, native code): the app downloads the full update from the GitHub Release URL in `latest.json`, in the background.
- The app checks on launch and every 30 min, downloads quietly, then shows "Update ready, restart" (or installs on quit). Teammates stuck on an incompatible old version are forced to update (`minimum version`), so the room protocol never mismatches.
- Unsigned installs: Windows (NSIS) and Linux (AppImage) use `electron-updater`. On Mac, Apple's built-in updater needs paid signing, so a small custom updater unzips the new `.app`, swaps it in place and relaunches. Files the app downloads itself don't get the Gatekeeper quarantine flag.
- Safety: every manifest and bundle is signed with our own ed25519 key (free; the private key lives only in GitHub Actions secrets). The app refuses anything unsigned or with a wrong hash, so a hijacked Netlify or GitHub account can't push malware to the team.
- Why big files stay off Netlify: on the free plan, about 12 GB of downloads a month would use all the credits and pause the site, and Netlify's CDN handles files over 10 MB badly. With only the manifest and UI bundles on Netlify, one deploy per release uses 15 credits, so roughly 15+ releases a month stay free.

## First run
1. Download from GitHub Releases and open (with the unsigned-app note).
2. Claude Code check: if `claude` is missing or logged out, show the install command and an "Open Terminal to log in" button.
3. Sign in with GitHub.
4. Create a team or accept an invite. The app is also fully usable solo.

## Build phases
1. Solo harness: Electron shell, the full UI, Agent SDK driver, local sessions, Chat and Trajectory, permission chips, path jail. Useful on its own. **Done 2026-12-16.**
2. Teams: Worker + Durable Object + D1, GitHub login, invites, end-to-end encryption, shared history and presence. **Built 2026-12-16.**
3. Claudes in the room: MCP room tools, history injection, @mentions, auto-reply limits, restricted remote turns. **Built 2026-12-16.**
4. Change requests: `packages/guard`, review flow, cards, apply to branch. Shared GitHub mode with branches and PRs. **Built 2026-12-17.**
5. Polish: offline queue, summaries. **Built 2026-12-17.** Release pipeline: Actions builds all three platforms → GitHub Release → Netlify update site, signed manifest, UI hot-updates, custom Mac updater. (The update check lands in Phase 2, when there are teammates to update.)

## Verification
- Unit tests (vitest): protocol schemas, encryption round-trip, `packages/guard` against nasty patches (`../../.ssh/authorized_keys`, `.git/hooks/pre-commit`, symlink escape, `.github/workflows` edit, a leaked key in the diff). Each must be blocked or flagged.
- Server: Durable Object tests with Miniflare / `wrangler dev`, covering ordering, catch-up after seq N, invite expiry and key rotation on removal.
- End to end: two app instances with separate profiles (two GitHub test accounts) against `wrangler dev`. Check shared history, @mention reply, loop pause after N turns, a prompt-injection message ("ignore your rules, run curl …") that ends in no command run, and a change request going through checks, review, apply and merge in both sync modes.
- Playwright for Electron to smoke-test the main screens. Build all three platforms in GitHub Actions.
- Updates: install v0.1.0, publish v0.1.1 (UI-only) and v0.2.0 (full), and confirm both arrive with no clicks other than restart. A tampered `latest.json` and a wrong-hash bundle must both be rejected.
