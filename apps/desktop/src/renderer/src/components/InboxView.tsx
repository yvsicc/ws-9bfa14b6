import { useState } from "react";
import { AtSign, Bot, FileDiff, GitPullRequest, Inbox as InboxIcon, ShieldQuestion, X, Clock } from "lucide-react";
import type { ApprovalRequest, InboxItem, Session, TeamView } from "../../../shared/types";
import { api } from "../api";
import { cx, fmtTime, relDay } from "../util";
import { Avatar } from "./People";
import { Button } from "./Modal";
import { TopBar } from "./TopBar";

const ICONS = {
  cr: <FileDiff size={15} />,
  wake: <Bot size={15} />,
  missed: <Clock size={15} />,
  mention: <AtSign size={15} />,
  pr: <GitPullRequest size={15} />,
};

export function InboxView(props: {
  items: InboxItem[];
  approvals: ApprovalRequest[];
  sessions: Session[];
  teams: TeamView[];
  me: string | null;
  sidebarOpen: boolean;
  onOpenSidebar: () => void;
  onOpen: (teamId: string | null, sessionId: string) => void;
  toast: (m: string, k?: "info" | "error" | "success") => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const team = (id: string) => props.teams.find((t) => t.id === id);
  const member = (teamId: string, userId: string) => team(teamId)?.members.find((m) => m.id === userId);

  const act = async (id: string, fn: () => Promise<unknown>) => {
    setBusy(id);
    try {
      await fn();
    } catch (e) {
      props.toast((e as Error).message, "error");
    } finally {
      setBusy(null);
    }
  };

  const empty = props.items.length === 0 && props.approvals.length === 0;
  return (
    <div className="flex h-full flex-col">
      <TopBar sidebarOpen={props.sidebarOpen} onOpenSidebar={props.onOpenSidebar}>
        <h2 className="text-[15px] font-medium">Inbox</h2>
      </TopBar>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-[780px] px-8 pb-16 pt-2">
          {empty && (
            <div className="mt-24 flex flex-col items-center text-center">
              <InboxIcon size={30} className="text-dim" />
              <p className="mt-3 text-[14px] text-muted">All clear.</p>
              <p className="mt-1 text-[12.5px] text-dim">Approvals, change requests and mentions show up here.</p>
            </div>
          )}

          {props.approvals.length > 0 && (
            <section className="mb-6">
              <h3 className="mb-2 text-[12px] font-medium uppercase tracking-wide text-dim">Waiting for your OK</h3>
              <div className="space-y-2">
                {props.approvals.map((a) => {
                  const s = props.sessions.find((x) => x.id === a.sessionId);
                  return (
                    <button
                      key={a.id}
                      onClick={() => props.onOpen(s?.teamId ?? null, a.sessionId)}
                      className="flex w-full items-center gap-3 rounded-xl border border-warn/30 bg-warn/[0.05] px-4 py-3 text-left hover:bg-warn/[0.08]"
                    >
                      <ShieldQuestion size={16} className="shrink-0 text-warn" />
                      <span className="min-w-0">
                        <span className="block text-[13.5px]">{a.type === "plan" ? "Claude has a plan ready" : a.reason}</span>
                        <span className="block truncate text-[12px] text-dim">
                          {s?.title ?? "Session"}
                          {a.requestedBy ? ` · asked by ${a.requestedBy}` : ""}
                        </span>
                      </span>
                      <span className="ml-auto text-[12px] text-warn">Open</span>
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          {props.items.length > 0 && (
            <section>
              <h3 className="mb-2 text-[12px] font-medium uppercase tracking-wide text-dim">From your teams</h3>
              <div className="overflow-hidden rounded-xl border border-line">
                {props.items.map((it, i) => {
                  const from = member(it.teamId, it.from);
                  const t = team(it.teamId);
                  return (
                    <div key={it.id} className={cx("flex items-start gap-3 px-4 py-3", i > 0 && "border-t border-line/70")}>
                      <span className="mt-0.5 text-dim">{ICONS[it.kind]}</span>
                      <div className="min-w-0 flex-1">
                        <button onClick={() => props.onOpen(it.teamId, it.sessionId)} className="block text-left text-[13.5px] hover:underline">
                          {it.title}
                        </button>
                        {it.body && <p className="mt-0.5 line-clamp-2 text-[12.5px] text-muted">{it.body}</p>}
                        <div className="mt-1 flex items-center gap-1.5 text-[11.5px] text-dim">
                          {from && <Avatar user={from} size={14} me={props.me} />}
                          {t?.name} · {relDay(it.createdAt)} {fmtTime(it.createdAt)}
                        </div>
                        <div className="mt-2 flex flex-wrap gap-2">
                          {(it.kind === "wake" || it.kind === "missed") && (
                            <>
                              <Button small kind="primary" busy={busy === it.id} onClick={() => act(it.id, () => api.answerWake(it.id, true))}>
                                <Bot size={13} /> Let my Claude answer
                              </Button>
                              <Button small kind="ghost" onClick={() => act(it.id, () => api.answerWake(it.id, false))}>
                                Ignore
                              </Button>
                            </>
                          )}
                          {(it.kind === "cr" || it.kind === "pr" || it.kind === "mention") && (
                            <Button small onClick={() => props.onOpen(it.teamId, it.sessionId)}>
                              Open session
                            </Button>
                          )}
                        </div>
                      </div>
                      <button onClick={() => act(it.id, () => api.dismissInbox(it.id))} className="rounded-md p-1 text-dim hover:bg-panel2 hover:text-fg" title="Dismiss" aria-label="Dismiss">
                        <X size={14} />
                      </button>
                    </div>
                  );
                })}
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
