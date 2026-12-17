import { useCallback, useEffect, useState } from "react";
import { Crown, Laptop, Link2, LogOut, Pencil, Plus, Trash2, UserMinus, UserPlus, X, KeyRound, Lock, GitBranch } from "lucide-react";
import type { TeamSessionInfo, TeamView } from "../../../shared/types";
import { api } from "../api";
import { cx, relDay } from "../util";
import { Avatar } from "./People";
import { Button, Modal, inputClass } from "./Modal";
import { InviteModal } from "./TeamModals";
import { TopBar } from "./TopBar";

export function TeamPage(props: {
  team: TeamView;
  me: string;
  sessions: TeamSessionInfo[];
  sidebarOpen: boolean;
  onOpenSidebar: () => void;
  onOpenSession: (id: string) => void;
  onNewSession: () => void;
  onGone: () => void;
  toast: (m: string, k?: "info" | "error" | "success") => void;
}) {
  const t = props.team;
  const owner = t.role === "owner";
  const [inviting, setInviting] = useState(false);
  const [invites, setInvites] = useState<{ code: string; lockedLogin: string | null; createdAt: number; expiresAt: number }[]>([]);
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(t.name);
  const [confirm, setConfirm] = useState<null | { kind: "remove"; userId: string; login: string } | { kind: "leave" } | { kind: "delete" }>(null);
  const [busy, setBusy] = useState(false);
  const [typed, setTyped] = useState("");

  const loadInvites = useCallback(() => {
    api.listInvites(t.id).then(setInvites).catch(() => setInvites([]));
  }, [t.id]);
  useEffect(() => {
    loadInvites();
  }, [loadInvites, inviting]);
  useEffect(() => {
    setName(t.name);
  }, [t.name]);

  const run = async (fn: () => Promise<void>, ok?: string) => {
    setBusy(true);
    try {
      await fn();
      if (ok) props.toast(ok, "success");
      setConfirm(null);
    } catch (e) {
      props.toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const active = props.sessions.filter((s) => !s.archived);
  return (
    <div className="flex h-full flex-col">
      <TopBar sidebarOpen={props.sidebarOpen} onOpenSidebar={props.onOpenSidebar} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-[820px] px-8 pb-16">
          <div className="mb-7 flex items-center gap-3">
            {renaming ? (
              <input
                autoFocus
                value={name}
                maxLength={60}
                onChange={(e) => setName(e.target.value)}
                onBlur={() => {
                  setRenaming(false);
                  if (name.trim() && name !== t.name) void run(() => api.renameTeam(t.id, name.trim()));
                }}
                onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
                className={inputClass + " h-11 max-w-[420px] text-[22px] font-semibold"}
              />
            ) : (
              <h1 className="text-[28px] font-semibold tracking-tight">{t.name}</h1>
            )}
            {owner && !renaming && (
              <button onClick={() => setRenaming(true)} className="rounded-md p-1.5 text-dim hover:bg-panel2 hover:text-fg" title="Rename team" aria-label="Rename team">
                <Pencil size={15} />
              </button>
            )}
            <span className={cx("ml-2 flex items-center gap-1.5 text-[12.5px]", t.conn === "online" ? "text-accent" : "text-dim")}>
              <span className={cx("h-2 w-2 rounded-full", t.conn === "online" ? "bg-accent" : t.conn === "connecting" ? "pulse-dot bg-warn" : "bg-dim")} />
              {t.conn === "online" ? "Connected" : t.conn === "connecting" ? "Connecting" : t.connError ?? "Offline"}
            </span>
            <div className="ml-auto flex gap-2">
              <Button kind="primary" onClick={props.onNewSession}>
                <Plus size={14} /> New session
              </Button>
              <Button onClick={() => setInviting(true)}>
                <UserPlus size={14} /> Invite
              </Button>
            </div>
          </div>

          <section className="mb-8">
            <h2 className="mb-2.5 text-[13px] font-medium text-muted">Sessions</h2>
            {active.length === 0 ? (
              <div className="rounded-xl border border-dashed border-line px-4 py-6 text-center text-[13px] text-dim">
                No sessions yet. <button onClick={props.onNewSession} className="text-accent hover:underline">Start one</button>.
              </div>
            ) : (
              <div className="overflow-hidden rounded-xl border border-line">
                {active.map((s, i) => (
                  <button key={s.id} onClick={() => props.onOpenSession(s.id)} className={cx("flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-panel", i > 0 && "border-t border-line/70")}>
                    {s.mode === "github" ? <GitBranch size={14} className="shrink-0 text-dim" /> : <Lock size={14} className="shrink-0 text-dim" />}
                    <span className={cx("truncate text-[13.5px]", s.unread > 0 && "font-medium")}>{s.title}</span>
                    {s.unread > 0 && <span className="rounded-full bg-[#7aa7ff]/20 px-1.5 text-[11px] text-[#9dbcff]">{s.unread} new</span>}
                    <span className="ml-auto shrink-0 text-[12px] text-dim">{relDay(s.lastActivity)}</span>
                  </button>
                ))}
              </div>
            )}
          </section>

          <section className="mb-8">
            <h2 className="mb-2.5 text-[13px] font-medium text-muted">People · {t.members.length}</h2>
            <div className="overflow-hidden rounded-xl border border-line">
              {t.members.map((m, i) => {
                const devices = t.devices.filter((d) => d.userId === m.id);
                const online = t.online.includes(m.id);
                return (
                  <div key={m.id} className={cx("flex items-center gap-3 px-4 py-3", i > 0 && "border-t border-line/70")}>
                    <Avatar user={m} size={32} me={props.me} online={online} />
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-[13.5px]">
                        <span className="font-medium">@{m.login}</span>
                        {m.name && <span className="truncate text-muted">{m.name}</span>}
                        {m.role === "owner" && <Crown size={12} className="text-warn" aria-label="Owner" />}
                        {m.id === props.me && <span className="text-[11.5px] text-dim">(you)</span>}
                      </div>
                      <div className="flex items-center gap-1 text-[12px] text-dim">
                        <Laptop size={11} /> {devices.length ? devices.map((d) => d.name).join(", ") : "No devices signed in"} · {online ? "online now" : "offline"}
                      </div>
                    </div>
                    {owner && m.id !== props.me && (
                      <button onClick={() => setConfirm({ kind: "remove", userId: m.id, login: m.login })} className="ml-auto rounded-md p-1.5 text-dim hover:bg-danger/10 hover:text-danger" title={`Remove @${m.login}`} aria-label={`Remove @${m.login}`}>
                        <UserMinus size={15} />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
            {!t.hasKey && (
              <p className="mt-3 flex items-center gap-2 text-[12.5px] text-warn">
                <KeyRound size={13} /> This computer doesn't have the team key yet. It arrives as soon as a teammate's Adapt is online.
              </p>
            )}
          </section>

          {invites.length > 0 && (
            <section className="mb-8">
              <h2 className="mb-2.5 text-[13px] font-medium text-muted">Open invites</h2>
              <div className="overflow-hidden rounded-xl border border-line">
                {invites.map((inv, i) => (
                  <div key={inv.code} className={cx("flex items-center gap-3 px-4 py-2.5 text-[13px]", i > 0 && "border-t border-line/70")}>
                    <Link2 size={14} className="text-dim" />
                    <span>{inv.lockedLogin ? `For @${inv.lockedLogin}` : "Anyone with the link"}</span>
                    <span className="text-[12px] text-dim">expires {new Date(inv.expiresAt).toLocaleDateString()}</span>
                    <button onClick={() => void run(async () => { await api.cancelInvite(t.id, inv.code); loadInvites(); }, "Invite cancelled.")} className="ml-auto rounded-md p-1 text-dim hover:bg-panel2 hover:text-fg" title="Cancel invite" aria-label="Cancel invite">
                      <X size={14} />
                    </button>
                  </div>
                ))}
              </div>
            </section>
          )}

          <section className="rounded-xl border border-line p-4">
            <h2 className="text-[13px] font-medium text-muted">Privacy</h2>
            <p className="mt-1.5 text-[12.5px] leading-relaxed text-dim">
              Messages are encrypted on each computer before they reach the team server, with a key only members' devices hold. When someone is removed, Adapt makes a new key so they can't read anything new.
            </p>
            <div className="mt-4 flex gap-2">
              {owner ? (
                <Button kind="ghost" className="text-danger hover:bg-danger/10 hover:text-danger" onClick={() => setConfirm({ kind: "delete" })}>
                  <Trash2 size={14} /> Delete team
                </Button>
              ) : (
                <Button kind="ghost" className="text-danger hover:bg-danger/10 hover:text-danger" onClick={() => setConfirm({ kind: "leave" })}>
                  <LogOut size={14} /> Leave team
                </Button>
              )}
            </div>
          </section>
        </div>
      </div>

      {inviting && <InviteModal team={t} onClose={() => setInviting(false)} />}
      {confirm && (
        <Modal
          title={confirm.kind === "remove" ? `Remove @${confirm.login}?` : confirm.kind === "leave" ? `Leave ${t.name}?` : `Delete ${t.name}?`}
          onClose={() => setConfirm(null)}
          footer={
            <>
              <Button kind="ghost" onClick={() => setConfirm(null)}>
                Cancel
              </Button>
              <Button
                kind="danger"
                busy={busy}
                disabled={confirm.kind === "delete" && typed !== t.name}
                onClick={() =>
                  void run(
                    confirm.kind === "remove"
                      ? () => api.removeMember(t.id, confirm.userId)
                      : confirm.kind === "leave"
                        ? async () => {
                            await api.leaveTeam(t.id);
                            props.onGone();
                          }
                        : async () => {
                            await api.deleteTeam(t.id);
                            props.onGone();
                          },
                    confirm.kind === "remove" ? `Removed @${confirm.login} and made a new team key.` : undefined,
                  )
                }
              >
                {confirm.kind === "remove" ? "Remove" : confirm.kind === "leave" ? "Leave" : "Delete for everyone"}
              </Button>
            </>
          }
        >
          <p className="text-[13px] leading-relaxed text-muted">
            {confirm.kind === "remove"
              ? `They lose access right away and their Adapt disconnects. Anything they already saw stays on their computer.`
              : confirm.kind === "leave"
                ? "You'll stop getting messages and the team's history is removed from this computer. Someone has to invite you again to come back."
                : "This deletes the team, its sessions and all its messages on the server, for everyone. It can't be undone."}
          </p>
          {confirm.kind === "delete" && (
            <input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={`Type ${t.name} to confirm`} className={inputClass + " mt-3"} />
          )}
        </Modal>
      )}
    </div>
  );
}
