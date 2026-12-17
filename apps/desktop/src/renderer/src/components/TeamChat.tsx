import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Check, ChevronRight, CircleAlert, Clock, Copy, Database, ExternalLink, FileDiff, GitBranch, GitMerge, GitPullRequest, Loader2, Pause,
  ShieldAlert, ShieldCheck, ShieldX, Sparkles, X, Ban, Play, Bot,
} from "lucide-react";
import type { ApprovalRequest, CrState, EphView, InboxItem, Payload, StoredEvent, TeamEntryView, TeamView } from "../../../shared/types";
import { api } from "../api";
import { cx, fmtDuration, fmtTime, fmtTokens } from "../util";
import { Markdown } from "./Markdown";
import { ApprovalCard } from "./ApprovalCard";
import { Avatar, ClaudeAvatar, colorFor } from "./People";
import { PatchView } from "./PatchView";
import { toolIcon } from "./toolSummary";
import { toolText } from "../../../shared/toolText";
import { Button } from "./Modal";

type P<K extends Payload["k"]> = Extract<Payload, { k: K }>;

type Item =
  | { t: "system"; e: TeamEntryView; text: ReactNode; icon?: ReactNode }
  | { t: "human"; e: TeamEntryView; p: P<"human"> }
  | { t: "claude"; e: TeamEntryView; p: P<"claude.text"> }
  | { t: "steps"; key: string; sender: string; steps: P<"claude.steps">["steps"]; first: TeamEntryView; last: TeamEntryView }
  | { t: "turnEnd"; e: TeamEntryView; p: P<"claude.turn"> }
  | { t: "cr"; e: TeamEntryView; p: P<"cr"> }
  | { t: "pr"; e: TeamEntryView; p: P<"pr"> };

export interface CrResponse {
  by: string;
  review?: P<"cr.review">;
  status?: P<"cr.status">;
}

function buildItems(entries: TeamEntryView[], login: (id: string) => string, me: string) {
  const items: Item[] = [];
  const responses = new Map<string, Map<string, CrResponse>>();
  let steps: Extract<Item, { t: "steps" }> | null = null;
  // Turns that said or did something, and turns that are over. A finished turn with nothing in it stays out of the chat.
  const busy = new Set<string>();
  const ended = new Set<string>();
  for (const e of entries) {
    const p = e.payload;
    if (p?.k === "claude.text" || p?.k === "claude.steps") busy.add(p.turnId);
    if (p?.k === "claude.turn" && p.phase === "end") ended.add(p.turnId);
  }
  const quiet = (turnId: string) => ended.has(turnId) && !busy.has(turnId);
  for (const e of entries) {
    const p = e.payload;
    if (!p) continue;
    if (p.k === "cr.review" || p.k === "cr.status") {
      const m = responses.get(p.crId) ?? new Map<string, CrResponse>();
      const r = m.get(e.sender) ?? { by: e.sender };
      if (p.k === "cr.review") r.review = p;
      else r.status = p;
      m.set(e.sender, r);
      responses.set(p.crId, m);
      continue;
    }
    if (p.k === "claude.steps") {
      if (steps && steps.sender === e.sender && steps.key.startsWith(p.turnId)) {
        steps.steps = [...steps.steps, ...p.steps];
        steps.last = e;
      } else {
        steps = { t: "steps", key: `${p.turnId}:${e.clientId}`, sender: e.sender, steps: [...p.steps], first: e, last: e };
        items.push(steps);
      }
      continue;
    }
    if (p.k === "claude.turn" && p.phase === "start") {
      if (p.trigger !== "self" && p.triggeredBy && !quiet(p.turnId)) {
        const who = e.sender === me ? "Your Claude" : `${login(e.sender)}'s Claude`;
        const by =
          p.trigger === "claude"
            ? p.triggeredBy === me
              ? "your Claude"
              : `${login(p.triggeredBy)}'s Claude`
            : p.triggeredBy === me
              ? "you"
              : `@${login(p.triggeredBy)}`;
        items.push({ t: "system", e, icon: <Bot size={12} />, text: `${who} is answering ${by}` });
      }
      continue;
    }
    steps = null;
    switch (p.k) {
      case "session.create":
        items.push({ t: "system", e, icon: <Sparkles size={12} />, text: <>{e.sender === me ? "You" : `@${login(e.sender)}`} started this session · {p.mode === "github" ? "Shared GitHub" : "Private"} mode</> });
        break;
      case "session.update":
        if (p.title) items.push({ t: "system", e, text: `${e.sender === me ? "You" : `@${login(e.sender)}`} renamed the session to "${p.title}"` });
        if (p.archived) items.push({ t: "system", e, text: `${e.sender === me ? "You" : `@${login(e.sender)}`} archived this session` });
        break;
      case "human":
        items.push({ t: "human", e, p });
        break;
      case "claude.text":
        items.push({ t: "claude", e, p });
        break;
      case "claude.turn":
        if (p.ok && quiet(p.turnId)) break;
        items.push({ t: "turnEnd", e, p });
        break;
      case "cr":
        items.push({ t: "cr", e, p });
        break;
      case "pr":
        items.push({ t: "pr", e, p });
        break;
      case "room.pause":
        items.push({ t: "system", e, icon: p.paused ? <Pause size={12} /> : <Play size={12} />, text: `${e.sender === me ? "You" : `@${login(e.sender)}`} ${p.paused ? "paused" : "resumed"} Claude-to-Claude replies` });
        break;
    }
  }
  return { items, responses };
}

/** Message text with @mentions picked out. */
function Mentioned({ text, me }: { text: string; me: string }) {
  const parts = text.split(/(@[a-z0-9][a-z0-9-]*)/gi);
  return (
    <>
      {parts.map((part, i) =>
        part.startsWith("@") && i % 2 === 1 ? (
          <span key={i} className={cx("rounded px-0.5 font-medium", part.toLowerCase() === `@${me.toLowerCase()}` || part.toLowerCase() === `@${me.toLowerCase()}-claude` ? "bg-warn/15 text-warn" : "text-accent")}>
            {part}
          </span>
        ) : (
          <Fragment key={i}>{part}</Fragment>
        ),
      )}
    </>
  );
}

function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      title="Copy"
      aria-label="Copy"
      onClick={() => {
        void api.copyText(text);
        setDone(true);
        setTimeout(() => setDone(false), 1200);
      }}
      className="rounded-md p-1 text-dim hover:bg-panel2 hover:text-fg"
    >
      {done ? <Check size={13} /> : <Copy size={13} />}
    </button>
  );
}

function StepsGroup({ item, name }: { item: Extract<Item, { t: "steps" }>; name: string }) {
  const [open, setOpen] = useState(false);
  const failed = item.steps.filter((s) => s.status !== "ok").length;
  const span = item.last.createdAt - item.first.createdAt;
  return (
    <div className="my-1 pl-9">
      <button onClick={() => setOpen((o) => !o)} className="flex items-center gap-1.5 py-1 text-[12.5px] text-dim hover:text-fg">
        <ChevronRight size={13} className={cx("transition", open && "rotate-90")} />
        <span>
          {name} worked · {item.steps.length} {item.steps.length === 1 ? "step" : "steps"}
          {span > 1000 ? ` · ${fmtDuration(span)}` : ""}
          {failed ? ` · ${failed} didn't go through` : ""}
        </span>
      </button>
      {open && (
        <div className="ml-1.5 border-l border-line pl-3">
          {item.steps.map((s, i) => (
            <div key={s.id + i} className="flex items-center gap-2 px-2 py-1 text-[12.5px] text-muted">
              <span className="shrink-0 text-dim">{toolIcon(s.tool)}</span>
              <span className={cx("shrink-0", s.status === "denied" && "text-warn")}>{s.status === "denied" ? `Blocked: ${s.tool.replace(/^mcp__adapt__/, "")}` : s.verb}</span>
              {s.target && <span className="truncate font-mono text-[11.5px] text-dim">{s.target}</span>}
              <span className="ml-auto shrink-0">
                {s.status === "ok" && <Check size={12} className="text-accent" />}
                {s.status === "error" && <X size={12} className="text-danger" />}
                {s.status === "denied" && <Ban size={12} className="text-warn" />}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

const VERDICT: Record<string, { label: string; icon: ReactNode; cls: string }> = {
  safe: { label: "Looks safe", icon: <ShieldCheck size={13} />, cls: "text-accent" },
  needs_look: { label: "Needs a look", icon: <ShieldAlert size={13} />, cls: "text-warn" },
  unsafe: { label: "Unsafe", icon: <ShieldX size={13} />, cls: "text-danger" },
};

function CrCard(props: {
  item: Extract<Item, { t: "cr" }>;
  responses: Map<string, CrResponse> | undefined;
  cr: CrState | undefined;
  me: string;
  login: (id: string) => string;
  localReady: boolean;
  onAskClaude: (text: string) => void;
}) {
  const { e, p } = props.item;
  const mine = e.sender === props.me;
  const forMe = !mine && (!p.to || p.to === props.me);
  const [showDiff, setShowDiff] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const cr = props.cr;
  const responses = [...(props.responses?.values() ?? [])].filter((r) => r.by !== e.sender);

  const act = async (name: string, fn: () => Promise<unknown>) => {
    setBusy(name);
    setErr(null);
    try {
      await fn();
    } catch (x) {
      setErr((x as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const status = cr?.status;
  const color = colorFor(e.sender, props.me);
  return (
    <div className="my-3 ml-9 overflow-hidden rounded-2xl border border-line bg-panel/70">
      <div className="flex items-start gap-3 px-4 pt-3.5">
        <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg" style={{ background: color + "1f", color }}>
          <FileDiff size={15} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-[11.5px] uppercase tracking-wide text-dim">
            Change request · {mine ? "from your Claude" : `from ${props.login(e.sender)}'s Claude`} → {p.to ? (p.to === props.me ? "you" : `@${props.login(p.to)}`) : "everyone"}
          </div>
          <div className="mt-0.5 text-[14.5px] font-medium">{p.title}</div>
          <div className="mt-0.5 text-[12px] text-dim">
            {p.files.length} {p.files.length === 1 ? "file" : "files"} · <span className="text-accent">+{p.additions}</span> <span className="text-danger">−{p.deletions}</span> · {fmtTime(e.createdAt)}
          </div>
        </div>
      </div>
      {p.summary && (
        <div className={cx("mx-4 mt-2 text-[13px] text-muted", !expanded && "line-clamp-3")}>
          <Markdown text={p.summary} />
        </div>
      )}
      {p.summary.length > 240 && (
        <button onClick={() => setExpanded((x) => !x)} className="mx-4 text-[12px] text-dim hover:text-fg">
          {expanded ? "Show less" : "Show more"}
        </button>
      )}

      <div className="mx-4 mt-3 space-y-1.5">
        {forMe && cr && (
          <>
            {cr.blocked.length > 0 ? (
              <div className="rounded-lg border border-danger/30 bg-danger/[0.06] px-3 py-2 text-[12.5px] text-danger">
                <div className="flex items-center gap-1.5 font-medium"><ShieldX size={13} /> Blocked by the safety checks</div>
                <ul className="mt-1 space-y-0.5">{cr.blocked.map((b, i) => <li key={i}>• {b.file ? <span className="font-mono">{b.file}</span> : null}{b.file ? ": " : ""}{b.detail}</li>)}</ul>
              </div>
            ) : cr.flags.length > 0 ? (
              <div className="rounded-lg border border-warn/30 bg-warn/[0.05] px-3 py-2 text-[12.5px] text-warn">
                <div className="flex items-center gap-1.5 font-medium"><ShieldAlert size={13} /> {cr.flags.length} {cr.flags.length === 1 ? "thing" : "things"} to look at</div>
                <ul className="mt-1 space-y-0.5 text-[12px]">{cr.flags.slice(0, 8).map((b, i) => <li key={i}>• <b className="font-medium">{b.kind}</b>{b.file ? <> in <span className="font-mono">{b.file}</span></> : null}: {b.detail}</li>)}</ul>
              </div>
            ) : (
              <div className="flex items-center gap-1.5 text-[12.5px] text-accent"><ShieldCheck size={13} /> Safety checks found nothing worrying</div>
            )}
            {cr.verdict && (
              <div className={cx("text-[12.5px]", VERDICT[cr.verdict.verdict].cls)}>
                <div className="flex items-center gap-1.5 font-medium">{VERDICT[cr.verdict.verdict].icon} Your Claude: {VERDICT[cr.verdict.verdict].label}</div>
                {cr.verdict.reasons.length > 0 && <ul className="mt-0.5 space-y-0.5 text-muted">{cr.verdict.reasons.map((r, i) => <li key={i}>• {r}</li>)}</ul>}
              </div>
            )}
          </>
        )}
        {mine &&
          responses.map((r) => (
            <div key={r.by} className="text-[12.5px]">
              {r.review && (
                <div className={VERDICT[r.review.verdict].cls}>
                  <div className="flex items-center gap-1.5">
                    {VERDICT[r.review.verdict].icon} {props.login(r.by)}'s Claude: {VERDICT[r.review.verdict].label}
                  </div>
                  {r.review.reasons.length > 0 && <p className="mt-0.5 line-clamp-2 pl-[19px] text-muted">{r.review.reasons.join(" · ")}</p>}
                </div>
              )}
              {r.status && (
                <div className={cx("flex items-center gap-1.5", r.status.status === "rejected" || r.status.status === "failed" ? "text-danger" : "text-accent")}>
                  {r.status.status === "merged" ? <GitMerge size={13} /> : r.status.status === "applied" ? <GitBranch size={13} /> : <X size={13} />}
                  @{props.login(r.by)} {r.status.status}
                  {r.status.status === "applied" && r.status.branch ? ` it on ${r.status.branch}` : ""}
                  {r.status.detail && r.status.status !== "applied" ? `: ${r.status.detail}` : ""}
                </div>
              )}
            </div>
          ))}
        {mine && responses.length === 0 && (
          <div className="flex items-center gap-1.5 text-[12.5px] text-dim"><Clock size={13} /> Waiting for {p.to ? `@${props.login(p.to)}` : "teammates"} to review it</div>
        )}
      </div>

      {showDiff && (
        <div className="mx-4 mt-3">
          <PatchView patch={p.patch} />
        </div>
      )}

      {err && <p className="mx-4 mt-2 text-[12.5px] text-danger">{err}</p>}
      {forMe && cr?.detail && !err && status !== "rejected" && <p className="mx-4 mt-2 text-[12.5px] text-warn">{cr.detail}</p>}

      <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-line/70 px-4 py-2.5">
        <Button small kind="ghost" onClick={() => setShowDiff((s) => !s)}>
          <FileDiff size={13} /> {showDiff ? "Hide changes" : "View changes"}
        </Button>
        {forMe && cr && (
          <>
            {status === "open" && !cr.blocked.length && (
              <>
                <Button small kind="primary" busy={busy === "apply"} disabled={!props.localReady} title={props.localReady ? "Apply it on a new branch in your copy" : "Pick your folder for this session first"} onClick={() => act("apply", () => api.crApply(p.crId))}>
                  <GitBranch size={13} /> Apply to a branch
                </Button>
                {!cr.verdict && (
                  <Button small busy={busy === "review"} disabled={!props.localReady} onClick={() => act("review", () => api.crReview(p.crId))}>
                    <ShieldCheck size={13} /> Ask my Claude to review
                  </Button>
                )}
                <Button small kind="ghost" busy={busy === "reject"} onClick={() => act("reject", () => api.crReject(p.crId, null))}>
                  Reject
                </Button>
              </>
            )}
            {status === "reviewing" && (
              <span className="flex items-center gap-1.5 text-[12.5px] text-dim"><Loader2 size={13} className="animate-spin" /> Your Claude is reviewing…</span>
            )}
            {status === "applied" && (
              <>
                <span className="flex items-center gap-1.5 text-[12.5px] text-accent"><GitBranch size={13} /> On {cr.branch}</span>
                <Button small kind="primary" busy={busy === "merge"} onClick={() => act("merge", () => api.crMerge(p.crId))}>
                  <GitMerge size={13} /> Merge into my branch
                </Button>
              </>
            )}
            {status === "merged" && <span className="flex items-center gap-1.5 text-[12.5px] text-accent"><GitMerge size={13} /> Merged</span>}
            {status === "rejected" && <span className="flex items-center gap-1.5 text-[12.5px] text-dim"><X size={13} /> Rejected{cr.detail ? `: ${cr.detail}` : ""}</span>}
            {(err || cr.detail) && status !== "merged" && status !== "rejected" && (
              <Button small kind="ghost" onClick={() => props.onAskClaude(`Apply change request ${p.crId} ("${p.title}") from @${props.login(e.sender)} by hand. Use show_change_request to read it, check it's safe, then make the same changes here.`)}>
                Ask my Claude to apply it by hand
              </Button>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function PrCard(props: { item: Extract<Item, { t: "pr" }>; me: string; login: (id: string) => string; localReady: boolean; teamId: string; sessionId: string; cr: CrState | undefined }) {
  const { e, p } = props.item;
  const mine = e.sender === props.me;
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [patch, setPatch] = useState<string | null>(null);
  const color = colorFor(e.sender, props.me);
  const cr = props.cr;
  const act = async (name: string, fn: () => Promise<unknown>) => {
    setBusy(name);
    setErr(null);
    try {
      await fn();
    } catch (x) {
      setErr((x as Error).message);
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="my-3 ml-9 overflow-hidden rounded-2xl border border-line bg-panel/70">
      <div className="flex items-start gap-3 px-4 py-3.5">
        <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg" style={{ background: color + "1f", color }}>
          <GitPullRequest size={15} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-[11.5px] uppercase tracking-wide text-dim">Pull request · {mine ? "you" : `@${props.login(e.sender)}`}</div>
          <div className="mt-0.5 text-[14.5px] font-medium">{p.title}</div>
          <div className="mt-0.5 font-mono text-[11.5px] text-dim">
            {p.branch} → {p.base}
          </div>
        </div>
      </div>
      {cr && (
        <div className="mx-4 mb-3 space-y-1.5">
          {cr.blocked.length > 0 ? (
            <div className="rounded-lg border border-danger/30 bg-danger/[0.06] px-3 py-2 text-[12.5px] text-danger">
              <div className="flex items-center gap-1.5 font-medium"><ShieldX size={13} /> Blocked by the safety checks</div>
              <ul className="mt-1 space-y-0.5">{cr.blocked.map((b, i) => <li key={i}>• {b.file ? <span className="font-mono">{b.file}: </span> : null}{b.detail}</li>)}</ul>
            </div>
          ) : cr.flags.length > 0 ? (
            <div className="rounded-lg border border-warn/30 bg-warn/[0.05] px-3 py-2 text-[12.5px] text-warn">
              <div className="flex items-center gap-1.5 font-medium"><ShieldAlert size={13} /> {cr.flags.length} {cr.flags.length === 1 ? "thing" : "things"} to look at</div>
              <ul className="mt-1 space-y-0.5 text-[12px]">{cr.flags.slice(0, 8).map((b, i) => <li key={i}>• <b className="font-medium">{b.kind}</b>{b.file ? <> in <span className="font-mono">{b.file}</span></> : null}: {b.detail}</li>)}</ul>
            </div>
          ) : (
            <div className="flex items-center gap-1.5 text-[12.5px] text-accent"><ShieldCheck size={13} /> Safety checks found nothing worrying</div>
          )}
          {cr.verdict && (
            <div className={cx("text-[12.5px]", VERDICT[cr.verdict.verdict].cls)}>
              <div className="flex items-center gap-1.5 font-medium">{VERDICT[cr.verdict.verdict].icon} Your Claude: {VERDICT[cr.verdict.verdict].label}</div>
              {cr.verdict.reasons.length > 0 && <ul className="mt-0.5 space-y-0.5 text-muted">{cr.verdict.reasons.map((r, i) => <li key={i}>• {r}</li>)}</ul>}
            </div>
          )}
          {cr.detail && cr.status !== "rejected" && <p className="text-[12.5px] text-warn">{cr.detail}</p>}
        </div>
      )}
      {patch && (
        <div className="mx-4 mb-3">
          <PatchView patch={patch} />
        </div>
      )}
      {err && <p className="mx-4 mb-2 text-[12.5px] text-danger">{err}</p>}
      {(p.url || !mine || cr) && (
      <div className="flex flex-wrap items-center gap-2 border-t border-line/70 px-4 py-2.5">
        {p.url && (
          <Button small kind="ghost" onClick={() => api.openExternal(p.url)}>
            <ExternalLink size={13} /> Open on GitHub
          </Button>
        )}
        {!mine && !cr && (
          <Button
            small
            busy={busy === "fetch"}
            disabled={!props.localReady}
            title={props.localReady ? "Fetch it and run the safety checks. Nothing changes until you merge." : "Pick your folder for this session first"}
            onClick={() => act("fetch", () => api.pullRequestIntoMine(props.teamId, props.sessionId, e.seq!))}
          >
            <GitMerge size={13} /> Bring into my copy
          </Button>
        )}
        {cr && (
          <>
            <Button small kind="ghost" onClick={async () => setPatch(patch ? null : await api.crPatch(cr.crId))}>
              <FileDiff size={13} /> {patch ? "Hide changes" : "View changes"}
            </Button>
            {cr.status === "open" && !cr.blocked.length && (
              <>
                <Button small kind="primary" busy={busy === "merge"} onClick={() => act("merge", () => api.crApply(cr.crId))}>
                  <GitMerge size={13} /> Merge into my branch
                </Button>
                {!cr.verdict && (
                  <Button small busy={busy === "review"} onClick={() => act("review", () => api.crReview(cr.crId))}>
                    <ShieldCheck size={13} /> Ask my Claude to review
                  </Button>
                )}
                <Button small kind="ghost" busy={busy === "reject"} onClick={() => act("reject", () => api.crReject(cr.crId, null))}>
                  Skip
                </Button>
              </>
            )}
            {cr.status === "reviewing" && <span className="flex items-center gap-1.5 text-[12.5px] text-dim"><Loader2 size={13} className="animate-spin" /> Your Claude is reviewing…</span>}
            {cr.status === "merged" && <span className="flex items-center gap-1.5 text-[12.5px] text-accent"><GitMerge size={13} /> Merged into your branch</span>}
            {cr.status === "rejected" && <span className="flex items-center gap-1.5 text-[12.5px] text-dim"><X size={13} /> Skipped</span>}
          </>
        )}
      </div>
      )}
      {mine && !p.url && <p className="mx-4 mb-3 text-[12px] text-dim">Pushed. This remote isn't on GitHub, so open the pull request on your git host. Teammates can bring the branch into their copy from here.</p>}
    </div>
  );
}

/** Inline answer buttons when a teammate asked your Claude and you chose to be asked first. */
function WakeActions({ item }: { item: InboxItem }) {
  const [busy, setBusy] = useState(false);
  return (
    <div className="mt-2 flex items-center gap-2 text-[12.5px]">
      <span className="text-warn">{item.kind === "missed" ? "Asked while you were away." : "They asked your Claude."}</span>
      <Button
        small
        kind="primary"
        busy={busy}
        onClick={async () => {
          setBusy(true);
          try {
            await api.answerWake(item.id, true);
          } finally {
            setBusy(false);
          }
        }}
      >
        <Bot size={13} /> Let my Claude answer
      </Button>
      <Button small kind="ghost" onClick={() => void api.answerWake(item.id, false)}>
        Ignore
      </Button>
    </div>
  );
}

function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return <span>{fmtDuration(now - since)}</span>;
}

export function TeamChat(props: {
  team: TeamView;
  sessionId: string;
  entries: TeamEntryView[];
  me: string;
  myLogin: string;
  localEvents: StoredEvent[];
  delta: string;
  runningSince?: number;
  approvals: ApprovalRequest[];
  ephs: Record<string, EphView>;
  crs: Record<string, CrState>;
  cwd: string;
  localReady: boolean;
  streak: number;
  streakLimit: number | null;
  wakes: InboxItem[];
  onAskClaude: (text: string) => void;
}) {
  const login = (id: string) => props.team.members.find((m) => m.id === id)?.login ?? "someone";
  const wakeFor = (seq: number | null) => (seq === null ? undefined : props.wakes.find((w) => w.ref === `w:${props.team.id}:${seq}`));
  const member = (id: string) => props.team.members.find((m) => m.id === id);
  const { items, responses } = useMemo(() => buildItems(props.entries, login, props.me), [props.entries, props.team.members, props.me]); // eslint-disable-line react-hooks/exhaustive-deps
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const running = !!props.runningSince;

  // My Claude's tool calls that are still going (finished ones are already in the room).
  const live = useMemo(() => {
    if (!props.runningSince) return [];
    const done = new Set<string>();
    for (const e of props.localEvents) if (e.data.kind === "tool_result") done.add(e.data.toolUseId);
    return props.localEvents.filter((e) => e.createdAt >= props.runningSince! - 1000 && e.data.kind === "tool_use" && !e.data.parent && !done.has(e.data.id));
  }, [props.localEvents, props.runningSince]);

  const ephList = Object.values(props.ephs).filter((x) => x.userId !== props.me);
  const typing = ephList.filter((x) => x.payload.k === "typing").map((x) => login(x.userId));
  const statuses = ephList.filter((x) => x.payload.k === "claude.status");

  useEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [items, props.delta, props.approvals.length, running, live.length, typing.length, statuses.length]);

  const lastTurnEnd = useMemo(() => {
    for (let i = items.length - 1; i >= 0; i--) if (items[i].t === "turnEnd") return items[i];
    return null;
  }, [items]);

  return (
    <div
      ref={scroller}
      onScroll={(e) => {
        const el = e.currentTarget;
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 100;
      }}
      className="min-h-0 flex-1 overflow-y-auto"
    >
      <div className="mx-auto w-full max-w-[880px] px-8 pb-10 pt-4">
        {items.length === 0 && !running && (
          <div className="mt-16 text-center text-[13.5px] text-dim">Nothing here yet. Say hello, or ask your Claude to start.</div>
        )}
        {items.map((it, idx) => {
          switch (it.t) {
            case "system":
              return (
                <div key={it.e.clientId} className="my-3 flex items-center justify-center gap-1.5 text-[12px] text-dim">
                  {it.icon} {it.text} · {fmtTime(it.e.createdAt)}
                </div>
              );
            case "human": {
              const mine = it.e.sender === props.me;
              const u = member(it.e.sender);
              const prev = items[idx - 1];
              const grouped = prev && prev.t === "human" && prev.e.sender === it.e.sender && it.e.createdAt - prev.e.createdAt < 120_000;
              if (mine)
                return (
                  <div key={it.e.clientId} className={cx("group flex flex-col items-end", grouped ? "mt-1" : "mt-6")}>
                    <div className="selectable max-w-[78%] whitespace-pre-wrap rounded-2xl bg-panel2 px-4 py-2.5 text-[14.5px] leading-relaxed">
                      <Mentioned text={it.p.text} me={props.myLogin} />
                    </div>
                    <div className="mt-1 flex items-center gap-1.5 text-[11.5px] text-dim">
                      {it.e.pending ? (
                        <span className="flex items-center gap-1"><Clock size={11} /> Sending…</span>
                      ) : (
                        <span className="opacity-0 transition group-hover:opacity-100">{fmtTime(it.e.createdAt)}</span>
                      )}
                      {it.p.to === "claude" && <span className="text-accent/80">to your Claude</span>}
                      <span className="opacity-0 transition group-hover:opacity-100"><CopyButton text={it.p.text} /></span>
                    </div>
                  </div>
                );
              return (
                <div key={it.e.clientId} className={cx("group flex gap-3", grouped ? "mt-1" : "mt-6")}>
                  <span className="w-6 shrink-0">{!grouped && u && <Avatar user={u} size={26} me={props.me} />}</span>
                  <div className="min-w-0 max-w-[78%]">
                    {!grouped && (
                      <div className="mb-1 flex items-baseline gap-2 text-[12.5px]">
                        <span className="font-medium" style={{ color: colorFor(it.e.sender, props.me) }}>@{login(it.e.sender)}</span>
                        <span className="text-[11px] text-dim">{fmtTime(it.e.createdAt)}</span>
                        {it.p.to === "claude" && <span className="text-[11px] text-dim">to their Claude</span>}
                      </div>
                    )}
                    <div className="selectable inline-block whitespace-pre-wrap rounded-2xl rounded-tl-md border border-line bg-panel px-4 py-2.5 text-[14.5px] leading-relaxed">
                      <Mentioned text={it.p.text} me={props.myLogin} />
                    </div>
                    {wakeFor(it.e.seq) && <WakeActions item={wakeFor(it.e.seq)!} />}
                  </div>
                </div>
              );
            }
            case "claude": {
              const mine = it.e.sender === props.me;
              const prev = items[idx - 1];
              const grouped = prev && (prev.t === "claude" || prev.t === "steps") && (prev.t === "claude" ? prev.e.sender : prev.sender) === it.e.sender;
              return (
                <div key={it.e.clientId} className={cx("group flex gap-3", grouped ? "mt-1.5" : "mt-6")}>
                  <span className="w-6 shrink-0">{!grouped && <ClaudeAvatar userId={it.e.sender} me={props.me} size={26} />}</span>
                  <div className="min-w-0 flex-1">
                    {!grouped && (
                      <div className="mb-1 flex items-baseline gap-2 text-[12.5px]">
                        <span className="font-medium" style={{ color: colorFor(it.e.sender, props.me) }}>{mine ? "Your Claude" : `${login(it.e.sender)}'s Claude`}</span>
                        <span className="text-[11px] text-dim">{fmtTime(it.e.createdAt)}</span>
                      </div>
                    )}
                    <div className="text-[14.5px]">
                      <Markdown text={it.p.text} />
                    </div>
                    {wakeFor(it.e.seq) && <WakeActions item={wakeFor(it.e.seq)!} />}
                    <div className="mt-0.5 opacity-0 transition group-hover:opacity-100">
                      <CopyButton text={it.p.text} />
                    </div>
                  </div>
                </div>
              );
            }
            case "steps": {
              const prev = items[idx - 1];
              const showHead = !(prev && ((prev.t === "claude" && prev.e.sender === it.sender) || (prev.t === "steps" && prev.sender === it.sender)));
              return (
                <Fragment key={it.key}>
                  {showHead && (
                    <div className="mt-6 flex items-center gap-3">
                      <ClaudeAvatar userId={it.sender} me={props.me} size={26} />
                      <span className="text-[12.5px] font-medium" style={{ color: colorFor(it.sender, props.me) }}>{it.sender === props.me ? "Your Claude" : `${login(it.sender)}'s Claude`}</span>
                    </div>
                  )}
                  <StepsGroup item={it} name={it.sender === props.me ? "Your Claude" : `${login(it.sender)}'s Claude`} />
                </Fragment>
              );
            }
            case "turnEnd": {
              const p = it.p;
              const mine = it.e.sender === props.me;
              if (p.ok) {
                if (it !== lastTurnEnd && !mine) return null;
                return (
                  <div key={it.e.clientId} className="mb-1 mt-2 flex items-center gap-3 pl-9 text-[11.5px] text-dim">
                    <span>{mine ? "Your Claude" : `${login(it.e.sender)}'s Claude`} finished in {fmtDuration(p.durationMs ?? 0)}</span>
                    {p.tokens ? (
                      <span className="flex items-center gap-1">
                        <Database size={11} /> {fmtTokens(p.tokens)} tok
                      </span>
                    ) : null}
                  </div>
                );
              }
              return (
                <div key={it.e.clientId} className={cx("my-2 ml-9 flex items-start gap-2 text-[12.5px]", p.stopped ? "text-dim" : "text-danger")}>
                  <CircleAlert size={13} className="mt-0.5 shrink-0" />
                  <span>
                    {mine ? "Your Claude" : `${login(it.e.sender)}'s Claude`} {p.stopped ? "was stopped" : "hit a problem"}
                    {p.error ? `: ${p.error}` : ""}
                  </span>
                </div>
              );
            }
            case "cr":
              return <CrCard key={it.e.clientId} item={it} responses={responses.get(it.p.crId)} cr={props.crs[it.p.crId]} me={props.me} login={login} localReady={props.localReady} onAskClaude={props.onAskClaude} />;
            case "pr":
              return <PrCard key={it.e.clientId} item={it} me={props.me} login={login} localReady={props.localReady} teamId={props.team.id} sessionId={props.sessionId} cr={it.e.seq ? props.crs[`pr-${it.e.seq}`] : undefined} />;
          }
        })}

        {running && (live.length > 0 || props.delta || props.approvals.length === 0) && (
          <div className="mt-4 flex gap-3">
            <ClaudeAvatar userId={props.me} me={props.me} size={26} />
            <div className="min-w-0 flex-1">
              {live.map((e) => {
                if (e.data.kind !== "tool_use") return null;
                const t = toolText(e.data.name, e.data.input, props.cwd);
                return (
                  <div key={e.id} className="flex items-center gap-2 py-0.5 text-[12.5px] text-muted">
                    <span className="text-dim">{toolIcon(e.data.name)}</span>
                    <span className="shimmer">{t.status}</span>
                  </div>
                );
              })}
              {props.delta ? (
                <div className="text-[14.5px]">
                  <Markdown text={props.delta} />
                </div>
              ) : (
                live.length === 0 && (
                  <div className="flex items-center gap-2 py-1 text-[13px] text-dim">
                    <span className="shimmer font-medium">Your Claude is thinking</span> · <Elapsed since={props.runningSince!} />
                  </div>
                )
              )}
            </div>
          </div>
        )}

        {statuses.map((s) => (
          <div key={s.userId} className="mt-4 flex items-center gap-3">
            <ClaudeAvatar userId={s.userId} me={props.me} size={22} />
            <span className="text-[12.5px] text-dim">
              <span style={{ color: colorFor(s.userId, props.me) }}>{login(s.userId)}'s Claude</span> ·{" "}
              <span className={s.payload.k === "claude.status" && s.payload.state === "waiting" ? "text-warn" : "shimmer"}>{s.payload.k === "claude.status" ? s.payload.text || "Working" : ""}</span>
            </span>
          </div>
        ))}

        {props.streakLimit !== null && props.streak >= props.streakLimit && (
          <div className="mx-auto mt-5 flex max-w-[520px] items-center gap-2 rounded-xl border border-line bg-panel/60 px-3.5 py-2.5 text-[12.5px] text-muted">
            <Pause size={14} className="shrink-0" /> Claudes went back and forth {props.streak} times in a row, so they've paused. Say something to keep them going.
          </div>
        )}

        {props.approvals.map((a) => (
          <div key={a.id} className="my-3 ml-9">
            <ApprovalCard req={a} cwd={props.cwd} />
          </div>
        ))}

        {typing.length > 0 && (
          <div className="mt-3 flex items-center gap-2 pl-9 text-[12px] text-dim">
            <span className="flex gap-0.5">
              <span className="pulse-dot h-1 w-1 rounded-full bg-dim" />
              <span className="pulse-dot h-1 w-1 rounded-full bg-dim [animation-delay:150ms]" />
              <span className="pulse-dot h-1 w-1 rounded-full bg-dim [animation-delay:300ms]" />
            </span>
            {typing.map((t) => `@${t}`).join(", ")} {typing.length === 1 ? "is" : "are"} typing
          </div>
        )}
      </div>
    </div>
  );
}
