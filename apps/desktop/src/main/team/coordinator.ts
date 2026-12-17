import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import { redactSecrets } from "@adapt/guard";
import { mentionsClaudeOf, mentionsPerson, parseMentions } from "@adapt/protocol";
import type { Payload, StepSummary } from "@adapt/protocol/types";
import type { Behavior, LiveEvent, NewTeamSessionInput, Session, TeamEntryView } from "../../shared/types";
import * as git from "../git";
import type { Runner } from "../runner";
import type { Store } from "../store";
import { ChangeRequests } from "./changes";
import { roomTools } from "./mcp";
import { roomContext, systemAppend, type Names } from "./prompt";
import type { TeamService } from "./service";

type Trigger =
  | { kind: "self"; text: string; clientId: string | null }
  | { kind: "human"; from: string; text: string; seq: number }
  | { kind: "claude"; from: string; text: string; seq: number };

const HARD_CLAUDE_LIMIT = 20;
const NO_REPLY = "NO_REPLY";
const STALE_MS = 24 * 3600_000;

export interface CoordinatorDeps {
  store: Store;
  runner: Runner;
  teams: TeamService;
  emit: (e: LiveEvent) => void;
  notify: (title: string, body: string, where: { teamId: string; sessionId: string }) => void;
  behavior: () => Behavior;
}

/**
 * The team brain on this computer: turns room messages into Claude turns (when allowed),
 * sends Claude's work back to the room, and runs change requests.
 */
export class Coordinator {
  readonly changes: ChangeRequests;
  private queue = new Map<string, { teamId: string; t: Trigger }[]>();
  private statusAt = new Map<string, number>();

  constructor(private d: CoordinatorDeps) {
    this.changes = new ChangeRequests({
      store: d.store,
      runner: d.runner,
      teams: d.teams,
      emit: d.emit,
      notify: d.notify,
      behavior: d.behavior,
      inboxChanged: () => this.inboxChanged(),
    });
  }

  inboxChanged() {
    this.d.emit({ type: "inbox", items: this.d.store.inbox() });
  }

  private names(teamId: string): Names {
    return {
      login: (id) => this.d.teams.loginOf(teamId, id),
      me: this.d.teams.myId() ?? "",
      meLogin: this.d.teams.myLogin() ?? "me",
    };
  }

  /* ---------------- Incoming room messages ---------------- */

  handleEntry(teamId: string, e: TeamEntryView, live: boolean) {
    const me = this.d.teams.myId();
    const login = this.d.teams.myLogin();
    const p = e.payload;
    if (!me || !login || !p || !e.sessionId) return;
    const fromMe = e.sender === me;
    const fresh = live || Date.now() - e.createdAt < STALE_MS;
    switch (p.k) {
      case "human":
        if (fromMe) return;
        if (mentionsClaudeOf(p.mentions, login)) this.onWake(teamId, e, "human", p.text, live, fresh);
        else if (mentionsPerson(p.mentions, login) && fresh) this.onMention(teamId, e, p.text);
        return;
      case "claude.text":
        if (fromMe) return;
        if (mentionsClaudeOf(p.mentions, login)) this.onWake(teamId, e, "claude", p.text, live, fresh);
        else if (mentionsPerson(p.mentions, login) && fresh) this.onMention(teamId, e, p.text);
        return;
      case "cr":
        if (fromMe) return;
        if (p.to && p.to !== me) return;
        this.changes.receive(teamId, e, live);
        return;
      case "pr":
        if (fromMe || !fresh) return;
        this.d.store.addInbox({
          kind: "pr", teamId, sessionId: e.sessionId, from: e.sender, ref: `pr:${teamId}:${e.seq}`,
          title: `@${this.d.teams.loginOf(teamId, e.sender)} opened a pull request`, body: p.title,
        });
        this.inboxChanged();
        if (live) this.d.notify(`@${this.d.teams.loginOf(teamId, e.sender)} opened a pull request`, p.title, { teamId, sessionId: e.sessionId });
        return;
      default:
        return;
    }
  }

  private onMention(teamId: string, e: TeamEntryView, text: string) {
    const from = this.d.teams.loginOf(teamId, e.sender);
    const isClaude = e.payload?.k === "claude.text";
    this.d.store.addInbox({
      kind: "mention", teamId, sessionId: e.sessionId!, from: e.sender, ref: `m:${teamId}:${e.seq}`,
      title: isClaude ? `${from}'s Claude mentioned you` : `@${from} mentioned you`, body: text.slice(0, 280),
    });
    this.inboxChanged();
    this.d.notify(isClaude ? `${from}'s Claude mentioned you` : `@${from} mentioned you`, text.slice(0, 140), { teamId, sessionId: e.sessionId! });
  }

  private onWake(teamId: string, e: TeamEntryView, kind: "human" | "claude", text: string, live: boolean, fresh: boolean) {
    const b = this.d.behavior();
    const sessionId = e.sessionId!;
    const from = this.d.teams.loginOf(teamId, e.sender);
    const ref = `w:${teamId}:${e.seq}`;
    if (kind === "human") {
      if (b.wakeByTeammates === "off" || !fresh) return;
      if (b.wakeByTeammates === "allow" && live) {
        this.startTurn(teamId, sessionId, { kind: "human", from: e.sender, text, seq: e.seq! });
        return;
      }
      this.d.store.addInbox({
        kind: live ? "wake" : "missed", teamId, sessionId, from: e.sender, ref,
        title: live ? `@${from} asked your Claude` : `@${from} asked your Claude while you were away`, body: text.slice(0, 400),
      });
      this.inboxChanged();
      this.d.notify(`@${from} asked your Claude`, text.slice(0, 140), { teamId, sessionId });
      return;
    }
    // Another Claude mentioned ours.
    if (b.claudeReplies === "off" || !live) return;
    if (this.paused(teamId, sessionId)) return;
    const limit = b.claudeReplies === "limited" ? Math.max(1, b.claudeReplyLimit) : HARD_CLAUDE_LIMIT;
    if (this.claudeStreak(teamId, sessionId) >= limit) return;
    this.startTurn(teamId, sessionId, { kind: "claude", from: e.sender, text, seq: e.seq! });
  }

  /** Claude-to-Claude turns in a row since a person last spoke. */
  claudeStreak(teamId: string, sessionId: string): number {
    const entries = this.d.store.sessionEntries(teamId, sessionId, 400);
    let n = 0;
    for (let i = entries.length - 1; i >= 0; i--) {
      const p = entries[i].payload;
      if (!p) continue;
      if (p.k === "human") break;
      if (p.k === "claude.turn" && p.phase === "start" && p.trigger === "claude") n++;
    }
    return n;
  }

  paused(teamId: string, sessionId: string): boolean {
    const entries = this.d.store.sessionEntries(teamId, sessionId, 400);
    for (let i = entries.length - 1; i >= 0; i--) {
      const p = entries[i].payload;
      if (p?.k === "room.pause") return p.paused;
    }
    return false;
  }

  /* ---------------- Turns ---------------- */

  startTurn(teamId: string, sessionId: string, t: Trigger) {
    const local = this.d.store.getSession(sessionId);
    if (!local?.cwd) {
      if (t.kind !== "self") {
        this.d.store.addInbox({
          kind: "missed", teamId, sessionId, from: t.from, ref: `w:${teamId}:${t.seq}`,
          title: `@${this.d.teams.loginOf(teamId, t.from)} asked your Claude`, body: `Pick a folder for this session so your Claude can answer. "${t.text.slice(0, 200)}"`,
        });
        this.inboxChanged();
      }
      return;
    }
    if (this.d.runner.isRunning(sessionId)) {
      const q = this.queue.get(sessionId) ?? [];
      if (q.length < 3) q.push({ teamId, t });
      this.queue.set(sessionId, q);
      return;
    }
    void this.runTurn(teamId, local, t).catch((e) => {
      console.error("team turn", e);
      this.d.emit({ type: "toast", kind: "error", message: (e as Error).message });
    });
  }

  private next(sessionId: string) {
    const q = this.queue.get(sessionId);
    const n = q?.shift();
    if (!q?.length) this.queue.delete(sessionId);
    if (n) setTimeout(() => this.startTurn(n.teamId, sessionId, n.t), 50);
  }

  private async runTurn(teamId: string, local: Session, t: Trigger) {
    const sessionId = local.id;
    const names = this.names(teamId);
    const me = names.me;
    const info = this.d.store.teamSession(teamId, sessionId);
    const team = this.d.teams.detail(teamId);

    // What happened in the room since this Claude last looked (leaving out its own work).
    const since = this.d.store.contextSeq(sessionId);
    const all = this.d.store.entriesAfter(teamId, sessionId, since, 150);
    const ctxEntries = all.filter((e) => {
      const p = e.payload;
      if (!p) return false;
      if (e.sender === me && (p.k === "claude.text" || p.k === "claude.steps" || p.k === "claude.turn")) return false;
      if (t.kind === "self" && t.clientId && e.clientId === t.clientId) return false;
      if (t.kind !== "self" && e.seq === t.seq) return false;
      return true;
    });
    const older = since === 0 && all.length >= 150;
    const header = since === 0 ? `Recent messages in this session${older ? " (older ones: use room_history)" : ""}:` : "New in this session since your last turn:";
    const ctx = roomContext(ctxEntries, names, header);
    const headSeq = Math.max(since, ...all.map((e) => e.seq ?? 0));
    this.d.store.setContextSeq(sessionId, headSeq);

    const fromLogin = t.kind === "self" ? names.meLogin : this.d.teams.loginOf(teamId, t.from);
    let ask: string;
    let display: { text: string; from: string | null };
    if (t.kind === "self") {
      ask = ctx ? `${ctx}\n\n@${names.meLogin} (your person) says:\n${t.text}` : t.text;
      display = { text: t.text, from: null };
    } else if (t.kind === "human") {
      ask = `${ctx}\n\n@${fromLogin} (a teammate, not your person) mentioned you and said:\n"""\n${t.text}\n"""\nAnswer them in plain text: your reply is posted to the chat automatically, so don't use tools to send it. To look at files, use Read, Grep and Glob: they're allowed. Commands, edits and web calls wait for @${names.meLogin}'s OK, so only use them if the answer really needs them. You can't send code to anyone in this turn.`.trim();
      display = { text: t.text, from: `@${fromLogin}` };
    } else {
      ask = `${ctx}\n\n${fromLogin}'s Claude mentioned you and said:\n"""\n${t.text}\n"""\nReply in plain text only if it moves the work forward, and keep it short: your reply is posted to the chat automatically. If no reply is needed (for example it's just an answer or a thank-you), reply with exactly ${NO_REPLY} and nothing else, and nothing is posted. Only @mention another Claude if you need it to do something. To look at files, use Read, Grep and Glob: they're allowed. Commands, edits and web calls wait for @${names.meLogin}'s OK, so only use them if really needed. You can't send code to anyone in this turn.`.trim();
      display = { text: t.text, from: `${fromLogin}'s Claude` };
    }

    const turnId = crypto.randomUUID();
    const trigger = t.kind === "self" ? "self" : t.kind;
    const triggeredBy = t.kind === "self" ? null : t.from;
    this.d.teams.post(teamId, sessionId, { k: "claude.turn", turnId, phase: "start", trigger, triggeredBy });

    const post = (p: Payload) => this.d.teams.post(teamId, sessionId, p);
    const status = (text: string, state: "working" | "waiting" | "idle" = "working") => {
      const now = Date.now();
      const last = this.statusAt.get(sessionId) ?? 0;
      if (state === "working" && now - last < 600) return;
      this.statusAt.set(sessionId, now);
      this.d.teams.eph(teamId, sessionId, { k: "claude.status", state, text: redactSecrets(text).text.slice(0, 160) });
    };

    const mode = info?.mode ?? "private";
    // Only your own requests can make your Claude share your code.
    const own = t.kind === "self";
    const tools = roomTools({
      history: (o) => this.history(teamId, sessionId, o),
      listChangeRequests: (o) => this.changes.list(teamId, sessionId, o.all),
      showChangeRequest: (id) => this.changes.show(id),
      sendChangeRequest: own ? (o) => this.changes.send(teamId, sessionId, o) : undefined,
      openPullRequest: own && mode === "github" ? (o) => this.openPullRequest(teamId, sessionId, o) : undefined,
    });

    await this.d.runner.run(sessionId, {
      display,
      prompt: ask,
      restricted: t.kind !== "self",
      requestedBy: t.kind === "self" ? null : t.kind === "human" ? `@${fromLogin}` : `${fromLogin}'s Claude`,
      systemAppend: systemAppend({
        meLogin: names.meLogin,
        teamName: team?.name ?? "team",
        title: info?.title ?? local.title,
        mode,
        cwd: local.cwd,
        members: (team?.members ?? []).map((m) => m.login),
      }),
      mcpServers: { adapt: tools },
      hooks: {
        onText: (text) => {
          // A Claude that has nothing to add stays quiet instead of posting pleasantries.
          if (text.trim() === NO_REPLY || text.trim() === `${NO_REPLY}.`) return;
          const clean = redactSecrets(text).text;
          post({ k: "claude.text", turnId, text: clean, mentions: parseMentions(clean) });
        },
        onStep: (s: StepSummary) => {
          post({ k: "claude.steps", turnId, steps: [{ ...s, target: redactSecrets(s.target).text }] });
        },
        onStatus: (text) => status(text, text.startsWith("Waiting") ? "waiting" : "working"),
        onEnd: (r) => {
          post({ k: "claude.turn", turnId, phase: "end", trigger, triggeredBy, ok: r.ok, stopped: r.stopped, durationMs: r.durationMs, tokens: r.tokens, error: r.error ? redactSecrets(r.error).text.slice(0, 300) : undefined });
          status("", "idle");
          this.d.store.setContextSeq(sessionId, this.d.store.lastSeq(teamId));
          this.next(sessionId);
        },
      },
    });
  }

  private history(teamId: string, sessionId: string, o: { beforeSeq?: number; limit: number; query?: string }): string {
    const names = this.names(teamId);
    let entries = o.beforeSeq
      ? this.d.store.entriesBefore(teamId, sessionId, o.beforeSeq, o.query ? 2000 : o.limit)
      : this.d.store.sessionEntries(teamId, sessionId, o.query ? 2000 : o.limit);
    if (o.query) {
      const q = o.query.toLowerCase();
      entries = entries.filter((e) => JSON.stringify(e.payload ?? "").toLowerCase().includes(q)).slice(-o.limit);
    }
    const lines = entries.map((e) => {
      const line = roomContext([e], names, "").split("\n").slice(1, -1).join("\n");
      return line ? `#${e.seq} ${line}` : null;
    }).filter(Boolean);
    if (!lines.length) return "No messages found.";
    return `${lines.join("\n")}\n(To see earlier ones, call again with before_seq=${entries[0]?.seq ?? 1}.)`;
  }

  /* ---------------- What the person does in the window ---------------- */

  sendMessage(teamId: string, sessionId: string, text: string, to: "claude" | "team") {
    const clean = text.trim();
    if (!clean) return;
    const local = this.d.store.getSession(sessionId);
    const target = to === "claude" && local?.cwd ? "claude" : "team";
    const view = this.d.teams.post(teamId, sessionId, { k: "human", text: clean, mentions: parseMentions(clean), to: target });
    if (target === "claude") this.startTurn(teamId, sessionId, { kind: "self", text: clean, clientId: view.clientId });
  }

  async createSession(input: NewTeamSessionInput): Promise<Session> {
    const me = this.d.teams.me();
    if (!me) throw new Error("Sign in first.");
    const id = crypto.randomUUID();
    const title = titleFrom(input.firstMessage);
    let cwd = input.cwd;
    let repo: { url: string; base: string } | null = null;
    if (input.sync === "github") {
      const info = await git.gitInfo(input.cwd);
      if (!info.isRepo || !info.remote) throw new Error("Shared GitHub mode needs a folder that's a git repository with a remote called origin.");
      const base = await git.remoteDefaultBranch(input.cwd);
      repo = { url: info.remote, base };
      cwd = await this.makeWorktree(input.cwd, me.user.login, title, id);
    }
    const local = this.d.store.createSession({ id, title, cwd, model: input.model, mode: input.mode, permission: input.permission, teamId: input.teamId });
    this.d.teams.post(input.teamId, id, { k: "session.create", id, title, mode: input.sync, repo });
    this.d.store.upsertTeamSession(input.teamId, { id, title, mode: input.sync, repo, createdBy: me.user.id, createdAt: Date.now() });
    this.d.teams.emitSessions(input.teamId);
    this.d.store.setSetting("lastFolder", input.cwd);
    if (input.firstMessage.trim()) this.sendMessage(input.teamId, id, input.firstMessage, input.to);
    return local;
  }

  private async makeWorktree(repoDir: string, login: string, title: string, id: string): Promise<string> {
    const info = await git.gitInfo(repoDir);
    const repoName = path.basename(info.root ?? repoDir);
    const short = id.slice(0, 6);
    const base = process.env.ADAPT_WORKTREES_DIR || path.join(os.homedir(), "Adapt", "worktrees");
    const dir = path.join(base, git.safeBranchPart(repoName), `${git.safeBranchPart(title)}-${short}`);
    const branchBase = await git.remoteDefaultBranch(repoDir);
    await git.createWorktree(repoDir, dir, `adapt/${git.safeBranchPart(login)}/${git.safeBranchPart(title)}-${short}`, branchBase);
    return dir;
  }

  /** A teammate opens a session someone else started: they choose where their own Claude works. */
  async setupSession(teamId: string, sessionId: string, cwd: string): Promise<Session> {
    const info = this.d.store.teamSession(teamId, sessionId);
    if (!info) throw new Error("That session wasn't found.");
    const me = this.d.teams.me();
    if (!me) throw new Error("Sign in first.");
    let dir = cwd;
    if (info.mode === "github") {
      const g = await git.gitInfo(cwd);
      if (!g.isRepo) throw new Error("Pick your copy (a git clone) of the project for this session.");
      if (info.repo && g.remote && !sameRepo(g.remote, info.repo.url)) throw new Error(`That folder is a different repository. This session uses ${info.repo.url}.`);
      dir = await this.makeWorktree(cwd, me.user.login, info.title, sessionId);
    }
    const existing = this.d.store.getSession(sessionId);
    const defaults = this.d.store.getSetting<{ permission: Session["permission"]; model: Session["model"] }>("defaults", { permission: "workspace", model: "default" });
    const s = existing
      ? this.d.store.updateSession(sessionId, { cwd: dir })
      : this.d.store.createSession({ id: sessionId, title: info.title, cwd: dir, model: defaults.model, mode: "standard", permission: defaults.permission, teamId });
    this.d.emit({ type: "session", session: s });
    this.d.teams.emitSessions(teamId);
    return s;
  }

  renameSession(teamId: string, sessionId: string, title: string) {
    const t = title.trim().slice(0, 200);
    if (!t) return;
    this.d.teams.post(teamId, sessionId, { k: "session.update", id: sessionId, title: t });
    this.d.store.updateTeamSession(teamId, sessionId, { title: t });
    const local = this.d.store.getSession(sessionId);
    if (local) this.d.emit({ type: "session", session: this.d.store.updateSession(sessionId, { title: t }) });
    this.d.teams.emitSessions(teamId);
  }

  archiveSession(teamId: string, sessionId: string) {
    this.d.teams.post(teamId, sessionId, { k: "session.update", id: sessionId, archived: true });
    this.d.store.updateTeamSession(teamId, sessionId, { archived: true });
    this.d.teams.emitSessions(teamId);
  }

  pause(teamId: string, sessionId: string, paused: boolean) {
    this.d.teams.post(teamId, sessionId, { k: "room.pause", paused });
  }

  answerWake(id: string, accept: boolean) {
    const item = this.d.store.getInbox(id);
    if (!item) return;
    this.d.store.resolveInbox(id);
    this.inboxChanged();
    if (!accept) return;
    const seq = Number(item.ref?.split(":").pop());
    const e = Number.isFinite(seq) ? this.d.store.entry(item.teamId, seq) : null;
    const text = e?.payload && (e.payload.k === "human" || e.payload.k === "claude.text") ? e.payload.text : item.body;
    this.startTurn(item.teamId, item.sessionId, { kind: "human", from: item.from, text, seq: Number.isFinite(seq) ? seq : 0 });
  }

  /* ---------------- GitHub mode ---------------- */

  async openPullRequest(teamId: string, sessionId: string, o?: { title: string; body: string }): Promise<string> {
    const local = this.d.store.getSession(sessionId);
    const info = this.d.store.teamSession(teamId, sessionId);
    if (!local?.cwd || !info) throw new Error("This session has no folder on this computer.");
    if (info.mode !== "github" || !info.repo) throw new Error("Pull requests are for sessions in shared GitHub mode.");
    const branch = await git.currentBranch(local.cwd);
    if (!branch) throw new Error("This folder isn't on a branch.");
    const title = (o?.title ?? info.title).slice(0, 120);
    await git.commitAll(local.cwd, title);
    await git.push(local.cwd, branch);
    const g = await git.gitInfo(local.cwd);
    const url = (await git.ghCreatePr(local.cwd, { title, body: o?.body ?? "", base: info.repo.base, head: branch })) ?? git.compareUrl(g.remote, info.repo.base, branch) ?? "";
    this.d.teams.post(teamId, sessionId, { k: "pr", url, branch, base: info.repo.base, title });
    return url
      ? `Pushed ${branch} and opened the pull request: ${url}`
      : `Pushed ${branch}. This remote isn't on GitHub, so open the pull request on your git host.`;
  }

  async pullRequestIntoMine(teamId: string, sessionId: string, seq: number) {
    const e = this.d.store.entry(teamId, seq);
    if (!e) throw new Error("That pull request wasn't found.");
    this.d.store.resolveInboxByRef(`pr:${teamId}:${seq}`);
    await this.changes.fromPullRequest(teamId, sessionId, e);
    this.inboxChanged();
  }
}

function titleFrom(text: string) {
  const line = text.trim().split("\n")[0].replace(/\s+/g, " ");
  return line.length > 60 ? line.slice(0, 57) + "…" : line || "New session";
}

function sameRepo(a: string, b: string) {
  const norm = (s: string) => s.toLowerCase().replace(/^git@([^:]+):/, "https://$1/").replace(/\.git$/, "").replace(/\/+$/, "").replace(/^https?:\/\/[^@]+@/, "https://");
  return norm(a) === norm(b);
}
