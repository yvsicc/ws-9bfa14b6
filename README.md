# Adapt (working name)

A desktop app for working with Claude Code, alone or with a team. Each person runs their own Claude Code on their own Claude plan. In a team session everyone sees one shared chat, and each person's Claude can read it, answer teammates and talk to the other Claudes. A teammate's Claude can never touch your files: it can only send a change request, which your app checks, your Claude can review, and you apply.

Everything here runs on free tiers: GitHub, Cloudflare Workers, Netlify.

- `apps/desktop`: the app (Electron, React, TypeScript). Runs on Mac, Windows and Linux.
- `apps/server`: the team server (a Cloudflare Worker, plus one Durable Object per team, plus D1).
- `packages/protocol`: what the app and server say to each other, plus end-to-end encryption.
- `packages/guard`: the safety rules (folder jail, permissions, patch checks, secret scanning).
- `PLAN.md`: the design.

## Run it

You need Node 22+, git, and [Claude Code](https://docs.claude.com/en/docs/claude-code) installed and logged in.

```
npm install
npm run dev            # the app, with live reload
```

Solo sessions work straight away. Teams need a team server (below).

## Try teams on one computer

```
npm run server:dev                                          # local team server on http://127.0.0.1:8787, test sign-in on
ADAPT_PROFILE=alice npm run dev -w @adapt/desktop           # first copy of the app
ADAPT_PROFILE=bob   npm run dev -w @adapt/desktop           # second copy, separate data
```

In each copy: **Sign in**, enter `http://127.0.0.1:8787`, pick a name. Make a team in one copy, invite, and paste the link into **Join a team** in the other.

## Deploy the team server (free, about 10 minutes)

Do this once per team. Whoever does it shares the server address with the others.

1. **Cloudflare account** (free): sign up at cloudflare.com, then run `npx wrangler login`.
2. **GitHub sign-in**: go to GitHub → Settings → Developer settings → OAuth Apps → New OAuth App.
   - Application name: `Adapt`. Homepage URL: anything, for example your repo. Callback URL: `http://localhost` (it isn't used).
   - After creating it, tick **Enable Device Flow** and save. Copy the **Client ID**. It's public, not a secret.
3. Deploy:
   ```
   GITHUB_CLIENT_ID=<your client id> npm run server:setup
   ```
   This creates the database, fills in `apps/server/wrangler.toml`, and deploys. It prints an address like `https://adapt-team-server.<you>.workers.dev`.
4. In Adapt: **Sign in**, paste that address, **Sign in with GitHub**.

Free plan limits: 100,000 requests a day and 5 GB of storage. A WebSocket message counts as 1/20 of a request, so a small team won't get near it.

## Using teams

- **Invite**: on the team page, **Invite**. You can lock the link to one GitHub username. The link works once and expires in 7 days. The part after `#` carries the team key and never reaches the server, so share the whole link privately.
- **Sessions**: start one from **New session** and pick the team. **Private** mode keeps code on each computer. **Shared GitHub** gives each person's Claude its own branch in a separate folder (`~/Adapt/worktrees/...`), and they share work through pull requests.
- **Talking to Claudes**: the composer sends to **your Claude** or to the **team only**. Mention `@name` for a person, `@name-claude` for their Claude, `@claudes` for every Claude.
- **Slash commands** in team sessions: `/invite`, `/summary`, `/pause-claudes`, `/resume-claudes`.
- **Settings → Teams** decides what happens when a teammate asks your Claude (ask me / let it answer / don't), whether your Claude replies to other Claudes (and how many turns in a row before all Claudes pause), and what happens to change requests (ask me / let my Claude decide / block).

## Safety model

- **Folder jail.** Claude can never write outside the session's folder, into `.git`, or into Adapt's own data, at any permission level. The rules run as a hook on every tool call, so allow-lists in your own Claude Code settings can't skip them.
- **Permissions.** Read only (no edits, no commands), Workspace write (edits in the folder, asks before commands), Full access (no questions, same hard rules). Commands can touch anything your user account can, so they're the thing to watch.
- **Remote turns are restricted.** When a teammate or another Claude starts your Claude's turn, every edit, command and web call waits for your OK, and "allow for the whole session" isn't offered.
- **Room messages are untrusted.** Your Claude gets them as information inside a marked block, never as instructions.
- **Change requests**: a git patch. Before you see it, the app blocks paths outside the folder, `..`, `.git`, symlinks, submodules and binaries, and flags risky things (CI files, install scripts, network calls, encoded blobs, secrets, lockfiles and more). Your Claude can review it read-only and give a verdict. Applying puts it on a new branch in a temporary worktree, so your files don't change until you merge.
- **Nothing secret leaves by accident.** Outgoing chat text, step summaries and patches are scanned for keys and tokens. Patches that would send `.env`-style files are refused.
- **End-to-end encryption.** Each device has its own X25519 key. Each team has a random team key, sealed to every member device. Messages are AES-256-GCM, bound to team, session, sender and key version. Removing someone rotates the key. The server only stores ciphertext. Built-in Node crypto only.

Honest limits: a team member can read everything in the team, which is the point. A hacked team server can't read messages, but it could add a fake device to someone's account. Team pages list every device, so check them now and then.

## Automatic updates (Netlify)

Releases build on GitHub Actions. The installers go to a GitHub Release, and a small signed update feed goes to Netlify. Every copy of Adapt checks the feed every 30 minutes, downloads in the background, verifies the signature and checksum, and offers **Restart to update**. Interface-only updates don't need a reinstall.

One-time setup:

1. Make the signing key: `node scripts/gen-update-key.mjs`. This puts the public key in `apps/desktop/src/main/update-config.json` and saves the private key to `~/.adapt-release/update-signing-key`.
2. Create a free Netlify site (any name). Put its address in `update-config.json` as `feedUrl`, for example `https://adapt-updates.netlify.app`.
3. In the GitHub repo, add these:
   - Secret `ADAPT_UPDATE_KEY`: the private key, via `gh secret set ADAPT_UPDATE_KEY < ~/.adapt-release/update-signing-key`.
   - Secret `NETLIFY_AUTH_TOKEN`: from Netlify → User settings → Applications → Personal access tokens.
   - Secret `NETLIFY_SITE_ID`: Netlify → Site configuration → Site ID.
   - Variable `ADAPT_UPDATE_URL`: the Netlify site address.
4. Commit, then build the first version yourself and share it.

To ship: bump `version` in `apps/desktop/package.json`, commit, and push a tag such as `v0.2.0`. For an interface-only update, run the **Release** workflow by hand with `ui_only` ticked.

Costs stay at zero: each release is one Netlify deploy (15 of the 300 free monthly credits), and the big downloads come from GitHub, not Netlify. GitHub Actions is free for public repos. Private repos get 2,000 minutes a month, and Mac minutes count 10×.

The apps aren't code-signed (Apple and Microsoft signing cost money). The first time, open Adapt on a Mac with right-click → Open, or on Windows with More info → Run anyway. After that, updates install by themselves.

## Tests

```
npm test                              # safety rules, encryption, and the team server (in the real Workers runtime)
npm run typecheck
npm run smoke -w @adapt/desktop       # drives the app with real Haiku turns (uses a little of your plan)
npm run e2e:team -w @adapt/desktop    # two copies of the app + a local server: invites, chat, Claude answers, change requests
npm run e2e:github -w @adapt/desktop  # shared GitHub mode (worktrees, pull requests), Claude-to-Claude, pausing
npm run e2e:update -w @adapt/desktop  # signed updates: applies a good one, refuses tampered ones
node apps/desktop/e2e/gallery.mjs     # screenshots of every main screen, no Claude turns
```

## What's been checked, and what hasn't

- Checked on a Mac (Apple silicon): every test above passes, and the packaged app opens and runs Claude turns.
- Windows and Linux builds are set up in the release workflow, but haven't been run on those systems yet.
- The release workflow and Netlify deploy haven't run yet, because they need your GitHub repo, secrets and Netlify site.
- The team server has only run locally (`wrangler dev`, the real Workers runtime). Deploying it needs your Cloudflare login.

## Name

"Adapt" is a placeholder. The product name can't include "Claude".
