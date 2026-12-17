import { useEffect, useMemo, useRef, useState } from "react";
import { PanelLeft, Plus, Search, Folder, FolderOpen, Settings as Gear, X, Inbox, ChevronRight, Users, UserPlus, LogIn, Download, CloudOff, Lock } from "lucide-react";
import type { AppState } from "../state";
import type { TeamView } from "../../../shared/types";
import { api } from "../api";
import { basename, cx } from "../util";
import { isMac } from "../api";
import { Logo } from "./Logo";
import { Avatar, AvatarStack } from "./People";

export type View =
  | { kind: "home"; teamId?: string | null }
  | { kind: "session"; id: string }
  | { kind: "team-session"; teamId: string; sessionId: string }
  | { kind: "team"; teamId: string }
  | { kind: "inbox" };

function Dot({ kind }: { kind: "waiting" | "running" | "unread" }) {
  return (
    <span
      className={cx(
        "ml-auto h-2 w-2 shrink-0 rounded-full",
        kind === "waiting" && "bg-warn",
        kind === "running" && "pulse-dot bg-accent",
        kind === "unread" && "bg-[#7aa7ff]",
      )}
      title={kind === "waiting" ? "Waiting for your OK" : kind === "running" ? "Claude is working" : "New messages"}
    />
  );
}

function TeamMenu(props: { onNewTeam: () => void; onJoin: () => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [open]);
  const item = "flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] hover:bg-panel2";
  return (
    <div className="relative" ref={ref}>
      <button onClick={() => setOpen((o) => !o)} className="rounded-md p-1 hover:bg-panel2 hover:text-fg" title="Teams" aria-label="Team actions">
        <Plus size={14} />
      </button>
      {open && (
        <div className="absolute right-0 top-full z-50 mt-1 w-48 rounded-xl border border-line bg-panel p-1 shadow-2xl shadow-black/50">
          <button className={item} onClick={() => { setOpen(false); props.onNewTeam(); }}>
            <Users size={14} /> New team
          </button>
          <button className={item} onClick={() => { setOpen(false); props.onJoin(); }}>
            <UserPlus size={14} /> Join a team
          </button>
        </div>
      )}
    </div>
  );
}

export function Sidebar(props: {
  state: AppState;
  view: View;
  onView: (v: View) => void;
  onSettings: () => void;
  onCollapse: () => void;
  onSignIn: () => void;
  onNewTeam: () => void;
  onJoin: () => void;
  /** Bumped by the Search shortcut. */
  searchSignal?: number;
}) {
  const { sessions, running, approvals, account, teams, teamSessions, inbox, update } = props.state;
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [closed, setClosed] = useState<Record<string, boolean>>({});
  const me = account?.user.id ?? null;
  const view = props.view;
  useEffect(() => {
    if (props.searchSignal) setSearching(true);
  }, [props.searchSignal]);

  const solo = useMemo(() => sessions.filter((s) => !s.teamId), [sessions]);
  const q = query.trim().toLowerCase();
  const groups = useMemo(() => {
    const list = q ? solo.filter((s) => s.title.toLowerCase().includes(q) || s.cwd.toLowerCase().includes(q)) : solo;
    const map = new Map<string, typeof list>();
    for (const s of list) map.set(s.cwd, [...(map.get(s.cwd) ?? []), s]);
    return [...map.entries()];
  }, [solo, q]);

  const waiting = (id: string) => approvals.some((a) => a.sessionId === id);
  const inboxCount = inbox.length + approvals.length;

  const teamRow = (t: TeamView) => {
    const list = (teamSessions[t.id] ?? []).filter((s) => !s.archived && (!q || s.title.toLowerCase().includes(q)));
    const isClosed = closed[`t:${t.id}`];
    const active = view.kind === "team" && view.teamId === t.id;
    return (
      <div key={t.id} className="mb-1.5">
        <div className={cx("group flex items-center gap-1 rounded-lg pr-1", active ? "bg-panel2" : "hover:bg-panel")}>
          <button
            onClick={() => setClosed((c) => ({ ...c, [`t:${t.id}`]: !c[`t:${t.id}`] }))}
            className="rounded-md p-1.5 text-dim hover:text-fg"
            aria-label={isClosed ? "Show sessions" : "Hide sessions"}
          >
            <ChevronRight size={13} className={cx("transition", !isClosed && "rotate-90")} />
          </button>
          <button onClick={() => props.onView({ kind: "team", teamId: t.id })} className="flex min-w-0 flex-1 items-center gap-2 py-1.5 text-left" title={`${t.name}: members and settings`}>
            <span className={cx("truncate text-[13.5px]", active ? "text-fg" : "text-muted group-hover:text-fg")}>{t.name}</span>
            {t.conn !== "online" && t.conn !== "connecting" && <CloudOff size={12} className="shrink-0 text-dim" aria-label="Offline" />}
            <span className="ml-auto">
              <AvatarStack users={t.members} me={me} online={t.online} max={3} size={17} />
            </span>
          </button>
          <button
            onClick={() => props.onView({ kind: "home", teamId: t.id })}
            className="rounded-md p-1 text-dim opacity-0 transition hover:bg-panel2 hover:text-fg group-hover:opacity-100"
            title={`New session in ${t.name}`}
            aria-label={`New session in ${t.name}`}
          >
            <Plus size={14} />
          </button>
        </div>
        {!isClosed && (
          <div>
            {!t.hasKey && (
              <p className="flex items-center gap-1.5 py-1 pl-8 pr-2 text-[12px] text-dim">
                <Lock size={11} /> Waiting for a teammate to share the key
              </p>
            )}
            {list.length === 0 && t.hasKey && <p className="py-1 pl-8 pr-2 text-[12px] text-dim">{q ? "Nothing matches." : "No sessions yet."}</p>}
            {list.map((s) => {
              const sel = view.kind === "team-session" && view.sessionId === s.id;
              return (
                <button
                  key={s.id}
                  onClick={() => props.onView({ kind: "team-session", teamId: t.id, sessionId: s.id })}
                  className={cx("flex w-full items-center gap-2 rounded-lg py-1.5 pl-8 pr-2 text-left text-[13px]", sel ? "bg-panel2 text-fg" : "text-muted hover:bg-panel hover:text-fg")}
                >
                  <span className={cx("truncate", s.unread > 0 && !sel && "font-medium text-fg")}>{s.title}</span>
                  {waiting(s.id) ? <Dot kind="waiting" /> : running[s.id] ? <Dot kind="running" /> : s.unread > 0 && !sel ? <Dot kind="unread" /> : null}
                </button>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  return (
    <aside className="relative flex w-[272px] shrink-0 flex-col border-r border-line bg-side">
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(120%_60%_at_0%_100%,rgba(79,209,165,0.06),transparent_60%)]" />
      <div className={cx("drag flex h-[52px] shrink-0 items-center justify-end px-3", !isMac && "justify-between")}>
        {!isMac && <span />}
        <button onClick={props.onCollapse} className="rounded-md p-1.5 text-dim hover:bg-panel2 hover:text-fg" title="Hide sidebar" aria-label="Hide sidebar">
          <PanelLeft size={17} />
        </button>
      </div>
      <div className="relative shrink-0 px-4 pb-4">
        <Logo />
      </div>
      <div className="relative shrink-0 space-y-1 px-3">
        <button
          onClick={() => props.onView({ kind: "home", teamId: view.kind === "team" || view.kind === "team-session" ? view.teamId : null })}
          className="flex h-10 w-full items-center justify-center gap-2 rounded-xl border border-line bg-panel2 text-[14px] font-medium text-fg transition hover:border-accent/40 hover:bg-[#26262b]"
        >
          <Plus size={16} /> New session
        </button>
        <button
          onClick={() => props.onView({ kind: "inbox" })}
          className={cx("mt-2 flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13.5px]", view.kind === "inbox" ? "bg-panel2 text-fg" : "text-muted hover:bg-panel hover:text-fg")}
        >
          <Inbox size={15} /> Inbox
          {inboxCount > 0 && <span className="ml-auto min-w-5 rounded-full bg-warn/20 px-1.5 text-center text-[11px] font-semibold leading-5 text-warn">{inboxCount}</span>}
        </button>
      </div>

      <div className="relative shrink-0 px-3">
        {searching ? (
          <div className="relative mt-0.5">
            <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-dim" />
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  setSearching(false);
                  setQuery("");
                }
              }}
              placeholder="Search sessions"
              aria-label="Search sessions"
              className="h-9 w-full rounded-lg border border-line bg-panel pl-8 pr-8 text-[13px] outline-none placeholder:text-dim focus:border-accent/50"
            />
            <button onClick={() => { setSearching(false); setQuery(""); }} className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded-md p-1 text-dim hover:text-fg" aria-label="Close search">
              <X size={13} />
            </button>
          </div>
        ) : (
          <button onClick={() => setSearching(true)} className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13.5px] text-muted hover:bg-panel hover:text-fg">
            <Search size={15} /> Search
          </button>
        )}
      </div>

      <nav className="relative mt-1 min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        <div className="mt-3 flex items-center px-2 pb-1 text-[11px] font-medium uppercase tracking-wider text-dim">
          <span>Teams</span>
          <span className="ml-auto">{account && <TeamMenu onNewTeam={props.onNewTeam} onJoin={props.onJoin} />}</span>
        </div>
        {!account ? (
          <div className="mx-1 mb-3 rounded-xl border border-line bg-panel/60 p-3">
            <p className="text-[12.5px] leading-relaxed text-muted">Work with teammates: shared chats where everyone's Claude can help.</p>
            <div className="mt-2.5 flex gap-1.5">
              <button onClick={props.onSignIn} className="flex h-7 items-center gap-1.5 rounded-lg bg-accent px-2.5 text-[12.5px] font-medium text-[#06281d] hover:brightness-110">
                <LogIn size={13} /> Sign in
              </button>
              <button onClick={props.onJoin} className="h-7 rounded-lg border border-line px-2.5 text-[12.5px] text-fg hover:bg-panel2">
                Join with a link
              </button>
            </div>
          </div>
        ) : teams.length === 0 ? (
          <div className="mx-1 mb-3 rounded-xl border border-dashed border-line p-3 text-[12.5px] text-muted">
            No teams yet.{" "}
            <button onClick={props.onNewTeam} className="text-accent hover:underline">Make one</button> or{" "}
            <button onClick={props.onJoin} className="text-accent hover:underline">join one</button>.
          </div>
        ) : (
          <div className="mb-2">{teams.map(teamRow)}</div>
        )}

        <div className="mt-3 flex items-center px-2 pb-1 text-[11px] font-medium uppercase tracking-wider text-dim">
          <span>Solo</span>
        </div>
        {groups.length === 0 && (
          <p className="px-3 py-1 text-[12.5px] leading-relaxed text-dim">{q ? "Nothing matches." : "Sessions just for you show up here, grouped by folder."}</p>
        )}
        {groups.map(([cwd, list]) => {
          const isClosed = closed[cwd];
          return (
            <div key={cwd} className="mb-1">
              <button
                onClick={() => setClosed((c) => ({ ...c, [cwd]: !c[cwd] }))}
                title={cwd}
                className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-[13.5px] text-muted hover:bg-panel2 hover:text-fg"
              >
                {isClosed ? <Folder size={15} /> : <FolderOpen size={15} />}
                <span className="truncate">{basename(cwd)}</span>
                <span className="ml-auto text-[11px] text-dim">{list.length}</span>
              </button>
              {!isClosed &&
                list.map((s) => (
                  <button
                    key={s.id}
                    onClick={() => props.onView({ kind: "session", id: s.id })}
                    className={cx(
                      "flex w-full items-center gap-2 rounded-lg py-1.5 pl-8 pr-2 text-left text-[13px]",
                      view.kind === "session" && view.id === s.id ? "bg-panel2 text-fg" : "text-muted hover:bg-panel hover:text-fg",
                    )}
                  >
                    <span className="truncate">{s.title}</span>
                    {waiting(s.id) ? <Dot kind="waiting" /> : running[s.id] ? <Dot kind="running" /> : null}
                  </button>
                ))}
            </div>
          );
        })}
      </nav>

      <div className="relative shrink-0 border-t border-line/60 p-2">
        {update?.status === "ready" && (
          <button
            onClick={() => api.installUpdate()}
            className="mb-1.5 flex w-full items-center gap-2 rounded-lg bg-accent/10 px-2.5 py-2 text-[12.5px] text-accent hover:bg-accent/15"
          >
            <Download size={14} /> {update.available?.kind === "app" ? `Restart to update to ${update.available.version}` : "Update ready. Reload"}
          </button>
        )}
        <div className="flex items-center gap-1">
          {account ? (
            <button onClick={props.onSettings} className="flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-panel2" title="Account and settings">
              <Avatar user={account.user} size={22} me={me} />
              <span className="truncate text-[13px] text-muted">@{account.user.login}</span>
            </button>
          ) : null}
          <button onClick={props.onSettings} className={cx("flex items-center justify-start gap-2 rounded-lg px-2.5 py-2 text-[13.5px] text-muted hover:bg-panel2 hover:text-fg", !account && "flex-1")} title="Settings">
            <Gear size={15} /> {!account && "Settings"}
          </button>
        </div>
      </div>
    </aside>
  );
}
