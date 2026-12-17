import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  MoreHorizontal, FolderOpen, Pencil, Archive, Pause, Play, GitPullRequest, UserPlus, Folder, Lock, GitBranch, Bot, MessagesSquare, GitCommitHorizontal,
  Gauge, Database,
} from "lucide-react";
import { DEFAULT_BEHAVIOR, type Behavior, type GitInfo, type Session, type TeamSessionInfo, type TeamView } from "../../../shared/types";
import type { AppState } from "../state";
import { api } from "../api";
import { basename, cx, fmtTokens } from "../util";
import { TeamChat } from "./TeamChat";
import { Changes } from "./Changes";
import { Trajectory } from "./Trajectory";
import { Composer, type Mentionable } from "./Composer";
import { Dropdown } from "./Dropdown";
import { modeOptions, modelOptions, permissionOptions } from "./options";
import { TopBar } from "./TopBar";
import { AvatarStack, ClaudeAvatar, Avatar } from "./People";
import { Button, Field, Modal, inputClass } from "./Modal";
import { InviteModal } from "./TeamModals";

type Tab = "chat" | "trajectory" | "changes";

function Menu(props: { items: { label: string; icon: ReactNode; onClick: () => void; danger?: boolean; hidden?: boolean }[] }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [open]);
  return (
    <div className="relative" ref={ref}>
      <button onClick={() => setOpen((o) => !o)} className="rounded-md p-1.5 text-dim hover:bg-panel2 hover:text-fg" title="More" aria-label="More">
        <MoreHorizontal size={17} />
      </button>
      {open && (
        <div className="absolute right-0 top-full z-50 mt-1 w-60 rounded-xl border border-line bg-panel p-1 shadow-2xl shadow-black/50">
          {props.items
            .filter((i) => !i.hidden)
            .map((i) => (
              <button
                key={i.label}
                onClick={() => {
                  setOpen(false);
                  i.onClick();
                }}
                className={cx("flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] hover:bg-panel2", i.danger && "text-danger hover:bg-danger/10")}
              >
                {i.icon} {i.label}
              </button>
            ))}
        </div>
      )}
    </div>
  );
}

export function TeamSessionView(props: {
  team: TeamView;
  info: TeamSessionInfo;
  local: Session | null;
  state: AppState;
  sidebarOpen: boolean;
  onOpenSidebar: () => void;
  loadEntries: () => void;
  loadEvents: (id: string) => void;
  toast: (m: string, k?: "info" | "error" | "success") => void;
}) {
  const { team, info, local, state } = props;
  const sessionId = info.id;
  const me = state.account!.user;
  const entries = state.teamEntries[sessionId] ?? [];
  const events = state.events[sessionId] ?? [];
  const runningSince = state.running[sessionId];
  const approvals = state.approvals.filter((a) => a.sessionId === sessionId);
  const [tab, setTab] = useState<Tab>("chat");
  const [renaming, setRenaming] = useState(false);
  const [title, setTitle] = useState(info.title);
  const [to, setTo] = useState<"claude" | "team">("claude");
  const [inviting, setInviting] = useState(false);
  const [git, setGit] = useState<GitInfo | null>(null);
  const [behavior, setBehavior] = useState<Behavior>(DEFAULT_BEHAVIOR);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    setTitle(info.title);
  }, [info.title]);
  useEffect(() => {
    props.loadEntries();
  }, [sessionId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (local) props.loadEvents(local.id);
  }, [local?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    api.getSetting<Partial<Behavior>>("behavior", {}).then((b) => setBehavior({ ...DEFAULT_BEHAVIOR, ...b }));
  }, []);
  useEffect(() => {
    if (local?.cwd) api.gitInfo(local.cwd).then(setGit).catch(() => setGit(null));
  }, [local?.cwd, entries.length]);
  // Mark as read while it's open.
  useEffect(() => {
    const t = setTimeout(() => void api.markRead(team.id, sessionId), 400);
    return () => clearTimeout(t);
  }, [entries.length, team.id, sessionId]);

  const localReady = !!local?.cwd;
  const paused = useMemo(() => {
    for (let i = entries.length - 1; i >= 0; i--) {
      const p = entries[i].payload;
      if (p?.k === "room.pause") return p.paused;
    }
    return false;
  }, [entries]);
  const streak = useMemo(() => {
    let n = 0;
    for (let i = entries.length - 1; i >= 0; i--) {
      const p = entries[i].payload;
      if (!p) continue;
      if (p.k === "human") break;
      if (p.k === "claude.turn" && p.phase === "start" && p.trigger === "claude") n++;
    }
    return n;
  }, [entries]);
  const myTokens = useMemo(() => events.reduce((n, e) => (e.data.kind === "result" ? n + e.data.inputTokens + e.data.outputTokens + e.data.cacheReadTokens : n), 0), [events]);
  const five = state.limits["five_hour"];
  const fivePct = five?.utilization != null ? Math.round(five.utilization <= 1 ? five.utilization * 100 : five.utilization) : null;

  const mentionables: Mentionable[] = useMemo(
    () => [
      ...team.members
        .filter((m) => m.id !== me.id)
        .map((m) => ({ handle: m.login, label: "person", kind: "person" as const, icon: <Avatar user={m} size={18} me={me.id} /> })),
      ...team.members.map((m) => ({
        handle: `${m.login.toLowerCase()}-claude`,
        label: m.id === me.id ? "your Claude" : `${m.login}'s Claude`,
        kind: "claude" as const,
        icon: <ClaudeAvatar userId={m.id} me={me.id} size={18} />,
      })),
      { handle: "claudes", label: "every Claude", kind: "group" as const },
      { handle: "team", label: "every person", kind: "group" as const },
    ],
    [team.members, me.id],
  );

  const setup = async () => {
    const f = await api.pickFolder();
    if (!f) return;
    setBusy("setup");
    try {
      await api.setupTeamSession(team.id, sessionId, f);
      props.toast("Your Claude is set up for this session.", "success");
    } catch (e) {
      props.toast((e as Error).message, "error");
    } finally {
      setBusy(null);
    }
  };

  const send = (text: string, target = to) => {
    if (text.trim() === "/pause-claudes" || text.trim() === "/resume-claudes") {
      api.pauseClaudes(team.id, sessionId, text.trim() === "/pause-claudes").catch((e) => props.toast((e as Error).message, "error"));
      return;
    }
    if (text.trim() === "/invite") {
      setInviting(true);
      return;
    }
    if (text.trim() === "/summary") {
      api
        .sendTeamMessage(team.id, sessionId, "Summarize this session so far for everyone: what was decided, what changed, and what's still open. Keep it short.", localReady ? "claude" : "team")
        .catch((e) => props.toast((e as Error).message, "error"));
      return;
    }
    setTab("chat");
    api.sendTeamMessage(team.id, sessionId, text, localReady ? target : "team").catch((e) => props.toast((e as Error).message, "error"));
  };

  const [prForm, setPrForm] = useState<{ title: string; body: string } | null>(null);
  const openPr = async () => {
    if (!prForm) return;
    setBusy("pr");
    try {
      const msg = await api.openPullRequest(team.id, sessionId, prForm.title.trim() || info.title, prForm.body);
      setPrForm(null);
      props.toast(msg, "success");
    } catch (e) {
      props.toast((e as Error).message, "error");
    } finally {
      setBusy(null);
    }
  };

  const tabs: { id: Tab; label: string }[] = [
    { id: "chat", label: "Chat" },
    { id: "trajectory", label: "Your Claude's steps" },
    { id: "changes", label: "Your changes" },
  ];

  return (
    <div className="flex h-full min-w-0 flex-col">
      <TopBar
        sidebarOpen={props.sidebarOpen}
        onOpenSidebar={props.onOpenSidebar}
        right={
          <div className="no-drag flex items-center gap-2">
            <AvatarStack users={team.members} me={me.id} online={team.online} max={5} size={22} />
            <Button small kind="ghost" onClick={() => setInviting(true)} title="Invite someone to this team">
              <UserPlus size={14} /> Invite
            </Button>
            <Menu
              items={[
                { label: "Rename", icon: <Pencil size={14} />, onClick: () => setRenaming(true) },
                { label: "Open folder", icon: <FolderOpen size={14} />, onClick: () => local?.cwd && void api.revealInFinder(local.cwd), hidden: !localReady },
                { label: "Change my folder", icon: <Folder size={14} />, onClick: () => void setup(), hidden: !localReady || info.mode === "github" },
                { label: paused ? "Resume Claude-to-Claude replies" : "Pause Claude-to-Claude replies", icon: paused ? <Play size={14} /> : <Pause size={14} />, onClick: () => void api.pauseClaudes(team.id, sessionId, !paused) },
                { label: "Push and open a pull request", icon: <GitPullRequest size={14} />, onClick: () => setPrForm({ title: info.title, body: "" }), hidden: info.mode !== "github" || !localReady },
                { label: "Archive for everyone", icon: <Archive size={14} />, onClick: () => void api.archiveTeamSession(team.id, sessionId), danger: true },
              ]}
            />
          </div>
        }
      >
        {renaming ? (
          <input
            autoFocus
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={() => {
              setRenaming(false);
              if (title.trim() && title !== info.title) void api.renameTeamSession(team.id, sessionId, title.trim());
              else setTitle(info.title);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") (e.target as HTMLInputElement).blur();
              if (e.key === "Escape") {
                setTitle(info.title);
                setRenaming(false);
              }
            }}
            className="no-drag h-8 min-w-0 max-w-[420px] flex-1 rounded-md border border-line bg-panel px-2 text-[15px] font-medium outline-none focus:border-accent/50"
          />
        ) : (
          <h2 onDoubleClick={() => setRenaming(true)} className="no-drag min-w-[80px] max-w-[46%] truncate text-[15px] font-medium" title={info.title}>
            {info.title}
          </h2>
        )}
        <span className="no-drag shrink-0 rounded-md bg-panel2 px-1.5 py-0.5 text-[11.5px] text-muted">{team.name}</span>
        <span className="no-drag flex shrink-0 items-center gap-1 text-[12px] text-dim" title={info.mode === "github" ? "Each Claude works on its own branch and opens pull requests" : "Code stays on each computer"}>
          {info.mode === "github" ? <GitBranch size={13} /> : <Lock size={13} />} {info.mode === "github" ? "Shared GitHub" : "Private"}
        </span>
        {localReady && (
          <span className="no-drag hidden min-w-0 items-center gap-1 text-[12px] text-dim xl:flex" title={`${local!.cwd}${git?.branch ? `\nBranch: ${git.branch}` : ""}`}>
            {git?.branch && info.mode === "github" ? <GitBranch size={13} className="shrink-0" /> : <Folder size={13} className="shrink-0" />}
            <span className="truncate">{git?.branch && info.mode === "github" ? git.branch.split("/").slice(-1)[0] : basename(local!.cwd)}</span>
          </span>
        )}
        {paused && <span className="shrink-0 rounded-md bg-warn/15 px-1.5 py-0.5 text-[11.5px] text-warn">Claude replies paused</span>}
      </TopBar>

      <div className="flex shrink-0 gap-6 border-b border-line px-6">
        {tabs.map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            className={cx("-mb-px border-b-2 py-2.5 text-[13.5px]", tab === t.id ? "border-accent text-fg" : "border-transparent text-dim hover:text-muted")}
          >
            {t.label}
          </button>
        ))}
      </div>

      {!localReady && (
        <div className="mx-auto mt-3 flex w-full max-w-[880px] items-center gap-3 rounded-xl border border-accent/30 bg-accent/[0.05] px-4 py-3 text-[13px]">
          <Bot size={16} className="shrink-0 text-accent" />
          <span className="text-muted">
            {info.mode === "github" && info.repo
              ? <>To let your Claude work here, pick your clone of <span className="font-mono text-fg">{info.repo.url.replace(/^https?:\/\//, "").replace(/\.git$/, "")}</span>. Adapt makes a separate branch for you.</>
              : "To let your Claude work here, pick the folder it should work in on this computer. You can chat without one."}
          </span>
          <Button small kind="primary" className="ml-auto shrink-0" busy={busy === "setup"} onClick={() => void setup()}>
            <Folder size={13} /> Choose folder
          </Button>
        </div>
      )}
      {localReady && git && !git.isRepo && info.mode === "private" && (
        <div className="mx-auto mt-3 flex w-full max-w-[880px] items-center gap-3 rounded-xl border border-line bg-panel/60 px-4 py-2.5 text-[12.5px]">
          <GitCommitHorizontal size={15} className="shrink-0 text-dim" />
          <span className="text-muted">Change requests between Claudes need git in this folder, so changes can be described and applied safely.</span>
          <Button
            small
            className="ml-auto shrink-0"
            busy={busy === "git"}
            onClick={async () => {
              setBusy("git");
              try {
                setGit(await api.gitInit(local!.cwd));
                props.toast("Turned on git and saved a starting point.", "success");
              } catch (e) {
                props.toast((e as Error).message, "error");
              } finally {
                setBusy(null);
              }
            }}
          >
            Turn on git
          </Button>
        </div>
      )}

      {tab === "chat" && (
        <TeamChat
          team={team}
          sessionId={sessionId}
          entries={entries}
          me={me.id}
          myLogin={me.login}
          localEvents={events}
          delta={state.deltas[sessionId] ?? ""}
          runningSince={runningSince}
          approvals={approvals}
          ephs={state.ephs[sessionId] ?? {}}
          crs={state.crs}
          cwd={local?.cwd ?? ""}
          localReady={localReady}
          streak={streak}
          streakLimit={behavior.claudeReplies === "limited" ? behavior.claudeReplyLimit : null}
          wakes={state.inbox.filter((i) => i.sessionId === sessionId && (i.kind === "wake" || i.kind === "missed"))}
          onAskClaude={(text) => send(text, "claude")}
        />
      )}
      {tab === "trajectory" && <Trajectory events={events} cwd={local?.cwd ?? ""} />}
      {tab === "changes" && <Changes events={events} cwd={local?.cwd ?? ""} />}

      <div className="shrink-0 px-8 pb-3 pt-1">
        <div className="mx-auto max-w-[880px]">
          <Composer
            autoFocus
            cwd={local?.cwd ?? null}
            running={!!runningSince}
            sendWhileRunning
            mentionables={mentionables}
            onTyping={() => void api.setTyping(team.id, sessionId)}
            onSubmit={(t) => send(t)}
            onStop={() => api.stop(sessionId)}
            placeholder={
              !localReady
                ? "Message the team. @mention a teammate or their Claude."
                : to === "claude"
                  ? runningSince
                    ? "Your Claude is working. Your next message waits for it."
                    : "Ask your Claude, or @mention a teammate or their Claude."
                  : "Message the team without asking your Claude."
            }
            left={
              localReady && local ? (
                <>
                  <Dropdown
                    up
                    compact
                    value={to}
                    icon={to === "claude" ? <Bot size={14} /> : <MessagesSquare size={14} />}
                    options={[
                      { value: "claude", label: "To my Claude", hint: "Your Claude answers. Everyone sees it." },
                      { value: "team", label: "Team only", hint: "Just a message. No Claude answers unless you @mention one." },
                    ]}
                    onChange={setTo}
                    title="Who should answer"
                  />
                  <Dropdown up compact value={local.permission} options={permissionOptions} onChange={(v) => api.updateSession(local.id, { permission: v })} title="What your Claude may do. Changes apply right away." />
                  <Dropdown up compact value={local.mode} options={modeOptions} onChange={(v) => api.updateSession(local.id, { mode: v })} title="Applies to your next message" />
                </>
              ) : undefined
            }
            right={localReady && local ? <Dropdown up compact align="right" value={local.model} options={modelOptions} onChange={(v) => api.updateSession(local.id, { model: v })} title="Applies to your next message" /> : undefined}
          />
          <div className="mt-2 flex items-center justify-center gap-5 text-[11.5px] text-dim">
            <span className="flex items-center gap-1">
              <Gauge size={12} /> {team.online.length} of {team.members.length} online
            </span>
            {myTokens > 0 && (
              <span className="flex items-center gap-1">
                <Database size={12} /> your Claude: {fmtTokens(myTokens)} tok
              </span>
            )}
            {fivePct != null && (
              <span className={cx("flex items-center gap-1.5", fivePct >= 80 && "text-warn")} title="Your Claude plan's 5-hour limit">
                <span className="relative inline-block h-1.5 w-12 overflow-hidden rounded-full bg-panel2">
                  <span className={cx("absolute inset-y-0 left-0 rounded-full", fivePct >= 80 ? "bg-warn" : "bg-accent")} style={{ width: `${Math.min(100, fivePct)}%` }} />
                </span>
                5-hour limit {fivePct}%
              </span>
            )}
            {team.conn !== "online" && <span className="text-warn">{team.conn === "connecting" ? "Connecting…" : "Offline: messages send when you're back"}</span>}
          </div>
        </div>
      </div>
      {inviting && <InviteModal team={team} onClose={() => setInviting(false)} />}
      {prForm && (
        <Modal
          title="Open a pull request"
          icon={<GitPullRequest size={17} className="text-accent" />}
          onClose={() => setPrForm(null)}
          footer={
            <>
              <Button kind="ghost" onClick={() => setPrForm(null)}>
                Cancel
              </Button>
              <Button kind="primary" busy={busy === "pr"} disabled={!prForm.title.trim()} onClick={() => void openPr()}>
                Push and open
              </Button>
            </>
          }
        >
          <p className="mb-4 text-[12.5px] leading-relaxed text-dim">
            Adapt commits everything on <span className="font-mono text-muted">{git?.branch ?? "your branch"}</span>, pushes it with your own git login, and opens the pull request
            {info.repo?.url.includes("github.com") ? " with the GitHub CLI if you have it, or in your browser." : "."}
          </p>
          <Field label="Title">
            <input autoFocus value={prForm.title} maxLength={120} onChange={(e) => setPrForm({ ...prForm, title: e.target.value })} className={inputClass} />
          </Field>
          <div className="mt-3">
            <Field label="Description (optional)">
              <textarea value={prForm.body} rows={5} onChange={(e) => setPrForm({ ...prForm, body: e.target.value })} className={inputClass + " h-auto resize-none py-2 leading-relaxed"} />
            </Field>
          </div>
        </Modal>
      )}
    </div>
  );
}
