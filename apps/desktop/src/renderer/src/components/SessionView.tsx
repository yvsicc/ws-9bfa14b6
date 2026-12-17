import { useEffect, useMemo, useRef, useState } from "react";
import { MoreHorizontal, PanelRight, FolderOpen, Trash2, Pencil, Gauge, Database, Folder } from "lucide-react";
import type { Session } from "../../../shared/types";
import type { AppState } from "../state";
import { api } from "../api";
import { basename, cx, fmtTokens, relPath } from "../util";
import { Chat } from "./Chat";
import { Changes, changedFiles } from "./Changes";
import { Trajectory } from "./Trajectory";
import { Composer } from "./Composer";
import { Dropdown } from "./Dropdown";
import { modeOptions, modelOptions, permissionOptions } from "./options";
import { TopBar } from "./TopBar";

type Tab = "chat" | "trajectory" | "changes";

function Menu(props: { onRename: () => void; onReveal: () => void; onDelete: () => void }) {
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
      <button onClick={() => setOpen((o) => !o)} className="rounded-md p-1.5 text-dim hover:bg-panel2 hover:text-fg" title="More">
        <MoreHorizontal size={17} />
      </button>
      {open && (
        <div className="absolute right-0 top-full z-50 mt-1 w-48 rounded-xl border border-line bg-panel p-1 shadow-2xl shadow-black/50">
          <button className={item} onClick={() => { setOpen(false); props.onRename(); }}><Pencil size={14} /> Rename</button>
          <button className={item} onClick={() => { setOpen(false); props.onReveal(); }}><FolderOpen size={14} /> Open folder</button>
          <button className={cx(item, "text-danger hover:bg-danger/10")} onClick={() => { setOpen(false); props.onDelete(); }}><Trash2 size={14} /> Delete session</button>
        </div>
      )}
    </div>
  );
}

export function SessionView(props: { session: Session; state: AppState; sidebarOpen: boolean; onOpenSidebar: () => void; onDeleted: () => void }) {
  const s = props.session;
  const events = props.state.events[s.id] ?? [];
  const runningSince = props.state.running[s.id];
  const approvals = props.state.approvals.filter((a) => a.sessionId === s.id);
  const [tab, setTab] = useState<Tab>("chat");
  const [panel, setPanel] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [title, setTitle] = useState(s.title);
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    setTitle(s.title);
  }, [s.title]);

  const update = (patch: Partial<Pick<Session, "title" | "model" | "mode" | "permission">>) => api.updateSession(s.id, patch);

  const stats = useMemo(() => {
    let tokens = 0, turns = 0;
    let last: { numTurns: number } | null = null;
    for (const e of events) if (e.data.kind === "result") {
      tokens += e.data.inputTokens + e.data.outputTokens + e.data.cacheReadTokens;
      turns += 1;
      last = e.data;
    }
    return { tokens, turns, steps: last?.numTurns ?? 0 };
  }, [events]);
  const files = useMemo(() => changedFiles(events), [events]);
  const five = props.state.limits["five_hour"];
  const fivePct = five?.utilization != null ? Math.round(five.utilization <= 1 ? five.utilization * 100 : five.utilization) : null;

  const tabs: { id: Tab; label: string }[] = [
    { id: "chat", label: "Chat" },
    { id: "trajectory", label: "Trajectory" },
    { id: "changes", label: files.length ? `Changes · ${files.length}` : "Changes" },
  ];

  return (
    <div className="flex h-full min-w-0">
      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar
          sidebarOpen={props.sidebarOpen}
          onOpenSidebar={props.onOpenSidebar}
          right={
            <div className="flex items-center gap-1">
              <button onClick={() => setPanel((p) => !p)} className={cx("rounded-md p-1.5 hover:bg-panel2 hover:text-fg", panel ? "text-fg" : "text-dim")} title="Details">
                <PanelRight size={17} />
              </button>
              <Menu onRename={() => setRenaming(true)} onReveal={() => api.revealInFinder(s.cwd)} onDelete={() => setConfirmDelete(true)} />
            </div>
          }
        >
          {renaming ? (
            <input
              autoFocus
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              onBlur={() => { setRenaming(false); if (title.trim() && title !== s.title) update({ title: title.trim() }); else setTitle(s.title); }}
              onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); if (e.key === "Escape") { setTitle(s.title); setRenaming(false); } }}
              className="no-drag h-8 min-w-0 max-w-[420px] flex-1 rounded-md border border-line bg-panel px-2 text-[15px] font-medium outline-none focus:border-accent/50"
            />
          ) : (
            <h2 onDoubleClick={() => setRenaming(true)} className="no-drag truncate text-[15px] font-medium" title={s.title}>{s.title}</h2>
          )}
          <span className="no-drag flex shrink-0 items-center gap-1 text-[12.5px] text-dim" title={s.cwd}>
            <Folder size={13} /> {basename(s.cwd)}
          </span>
          {s.mode === "plan" && <span className="shrink-0 rounded-md bg-accent/15 px-1.5 py-0.5 text-[11.5px] text-accent">Plan mode</span>}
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

        {tab === "chat" && <Chat events={events} delta={props.state.deltas[s.id] ?? ""} runningSince={runningSince} approvals={approvals} cwd={s.cwd} />}
        {tab === "trajectory" && <Trajectory events={events} cwd={s.cwd} />}
        {tab === "changes" && <Changes events={events} cwd={s.cwd} />}

        <div className="shrink-0 px-8 pb-3 pt-1">
          <div className="mx-auto max-w-[860px]">
            <Composer
              autoFocus
              cwd={s.cwd}
              running={!!runningSince}
              onSubmit={(t) => { setTab("chat"); api.send(s.id, t); }}
              onStop={() => api.stop(s.id)}
              placeholder={runningSince ? "Claude is working. Stop it to change course." : "Reply, or give Claude the next task."}
              left={
                <>
                  <Dropdown up compact value={s.permission} options={permissionOptions} onChange={(v) => update({ permission: v })} title="What Claude may do. Changes apply right away." />
                  <Dropdown up compact value={s.mode} options={modeOptions} onChange={(v) => update({ mode: v })} title="Applies to your next message" />
                </>
              }
              right={<Dropdown up compact align="right" value={s.model} options={modelOptions} onChange={(v) => update({ model: v })} title="Applies to your next message" />}
            />
            <div className="mt-2 flex items-center justify-center gap-5 text-[11.5px] text-dim">
              <span className="flex items-center gap-1"><Gauge size={12} /> {stats.turns} {stats.turns === 1 ? "turn" : "turns"} · {stats.steps} steps last turn</span>
              <span className="flex items-center gap-1"><Database size={12} /> {fmtTokens(stats.tokens)} tok</span>
              {fivePct != null && (
                <span className={cx("flex items-center gap-1.5", fivePct >= 80 && "text-warn")} title="Your Claude plan's 5-hour limit">
                  <span className="relative inline-block h-1.5 w-12 overflow-hidden rounded-full bg-panel2">
                    <span className={cx("absolute inset-y-0 left-0 rounded-full", fivePct >= 80 ? "bg-warn" : "bg-accent")} style={{ width: `${Math.min(100, fivePct)}%` }} />
                  </span>
                  5-hour limit {fivePct}%
                </span>
              )}
            </div>
          </div>
        </div>
      </div>

      {panel && (
        <aside className="w-[280px] shrink-0 overflow-y-auto border-l border-line bg-side">
          <div className="drag h-[52px]" />
          <div className="space-y-5 px-4 pb-6 text-[12.5px]">
            <section>
              <h3 className="mb-2 text-[11.5px] uppercase tracking-wide text-dim">Session</h3>
              <dl className="space-y-1.5">
                <div><dt className="text-dim">Folder</dt><dd className="selectable break-all text-muted">{s.cwd}</dd></div>
                <div><dt className="text-dim">Model</dt><dd className="text-muted">{modelOptions.find((m) => m.value === s.model)?.label}</dd></div>
                <div><dt className="text-dim">Permissions</dt><dd className="text-muted">{permissionOptions.find((m) => m.value === s.permission)?.label}</dd></div>
                <div><dt className="text-dim">Claude Code session</dt><dd className="selectable break-all font-mono text-[11px] text-muted">{s.claudeSessionId ?? "not started"}</dd></div>
              </dl>
            </section>
            <section>
              <h3 className="mb-2 text-[11.5px] uppercase tracking-wide text-dim">Files changed</h3>
              {files.length === 0 ? <p className="text-dim">None yet.</p> : (
                <ul className="space-y-1">
                  {files.map(([f]) => (
                    <li key={f}>
                      <button onClick={() => setTab("changes")} className="w-full truncate text-left font-mono text-[11.5px] text-muted hover:text-fg" title={f}>{relPath(f, s.cwd)}</button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        </aside>
      )}

      {confirmDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60" onMouseDown={() => setConfirmDelete(false)}>
          <div className="w-[380px] rounded-2xl border border-line bg-panel p-5" onMouseDown={(e) => e.stopPropagation()}>
            <h3 className="text-[15px] font-medium">Delete this session?</h3>
            <p className="mt-1.5 text-[13px] text-muted">This removes the chat history from this app. Your files and the Claude Code transcript stay where they are.</p>
            <div className="mt-4 flex justify-end gap-2">
              <button onClick={() => setConfirmDelete(false)} className="rounded-lg px-3.5 py-1.5 text-[13px] hover:bg-panel2">Cancel</button>
              <button onClick={async () => { await api.deleteSession(s.id); props.onDeleted(); }} className="rounded-lg bg-danger px-3.5 py-1.5 text-[13px] font-medium text-white hover:brightness-110">Delete</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
