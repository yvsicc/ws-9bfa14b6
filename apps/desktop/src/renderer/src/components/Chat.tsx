import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronRight, Check, X, Ban, Copy, CircleAlert, Database, Loader2 } from "lucide-react";
import type { ApprovalRequest, EventData, StoredEvent } from "../../../shared/types";
import { cx, fmtDuration, fmtTime, fmtTokens } from "../util";
import { Markdown } from "./Markdown";
import { ApprovalCard } from "./ApprovalCard";
import { toolInfo } from "./toolSummary";
import { DiffView, editsOf } from "./Changes";

type Use = Extract<EventData, { kind: "tool_use" }>;
type Res = Extract<EventData, { kind: "tool_result" }>;
type Perm = Extract<EventData, { kind: "permission" }>;

export interface Step {
  ev: StoredEvent;
  use: Use;
  result?: Res;
  denied?: Perm;
  inner: number;
}

type Item =
  | { t: "user"; ev: StoredEvent; text: string }
  | { t: "text"; ev: StoredEvent; text: string }
  | { t: "work"; key: number; steps: Step[] }
  | { t: "result"; ev: StoredEvent; data: Extract<EventData, { kind: "result" }>; lastText: string }
  | { t: "notice"; ev: StoredEvent; text: string; error: boolean };

export function buildItems(events: StoredEvent[]): Item[] {
  const results = new Map<string, Res>();
  const denied = new Map<string, Perm>();
  const innerCount = new Map<string, number>();
  for (const e of events) {
    const d = e.data;
    if (d.kind === "tool_result") results.set(d.toolUseId, d);
    if (d.kind === "permission" && d.toolUseId && d.decision === "denied") denied.set(d.toolUseId, d);
    if (d.kind === "tool_use" && d.parent) innerCount.set(d.parent, (innerCount.get(d.parent) ?? 0) + 1);
  }
  const items: Item[] = [];
  let work: Extract<Item, { t: "work" }> | null = null;
  let lastText = "";
  for (const e of events) {
    const d = e.data;
    if ("parent" in d && d.parent) continue;
    if (d.kind === "tool_use") {
      if (!work) {
        work = { t: "work", key: e.id, steps: [] };
        items.push(work);
      }
      work.steps.push({ ev: e, use: d, result: results.get(d.id), denied: denied.get(d.id), inner: innerCount.get(d.id) ?? 0 });
      continue;
    }
    if (d.kind === "tool_result" || d.kind === "permission") continue;
    work = null;
    if (d.kind === "user") { items.push({ t: "user", ev: e, text: d.text }); lastText = ""; }
    else if (d.kind === "assistant") { items.push({ t: "text", ev: e, text: d.text }); lastText = d.text; }
    else if (d.kind === "result") items.push({ t: "result", ev: e, data: d, lastText });
    else if (d.kind === "error") items.push({ t: "notice", ev: e, text: d.message, error: true });
    else if (d.kind === "system") items.push({ t: "notice", ev: e, text: d.text, error: false });
  }
  return items;
}

function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      title="Copy"
      onClick={() => {
        navigator.clipboard.writeText(text);
        setDone(true);
        setTimeout(() => setDone(false), 1200);
      }}
      className="rounded-md p-1 text-dim hover:bg-panel2 hover:text-fg"
    >
      {done ? <Check size={14} /> : <Copy size={14} />}
    </button>
  );
}

function Output({ text, error }: { text: string; error?: boolean }) {
  const [all, setAll] = useState(false);
  const lines = text.split("\n");
  const long = lines.length > 40;
  const shown = all || !long ? text : lines.slice(0, 40).join("\n");
  return (
    <div>
      <pre className={cx("selectable max-h-[420px] overflow-auto whitespace-pre-wrap rounded-lg border border-line bg-[#121214] px-3 py-2 font-mono text-[12px] leading-relaxed", error ? "text-danger" : "text-muted")}>
        {shown || "(no output)"}
      </pre>
      {long && (
        <button onClick={() => setAll((a) => !a)} className="mt-1 text-[12px] text-dim hover:text-fg">
          {all ? "Show less" : `Show all ${lines.length} lines`}
        </button>
      )}
    </div>
  );
}

function StepRow({ step, cwd, running }: { step: Step; cwd: string; running: boolean }) {
  const [open, setOpen] = useState(false);
  const info = toolInfo(step.use.name, step.use.input, cwd);
  const state = step.denied ? "denied" : step.result ? (step.result.isError ? "error" : "ok") : running ? "running" : "stopped";
  const edits = editsOf(step.use);
  return (
    <div>
      <button onClick={() => setOpen((o) => !o)} className="group flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-[13px] text-muted hover:bg-panel hover:text-fg">
        <span className="shrink-0 text-dim group-hover:text-muted">{info.icon}</span>
        <span className={cx("shrink-0", state === "denied" && "text-warn")}>{state === "denied" ? `Blocked: ${step.use.name}` : info.verb}</span>
        {info.target && <span className="truncate font-mono text-[12px] text-dim">{info.target}</span>}
        {step.inner > 0 && <span className="shrink-0 text-[11.5px] text-dim">· {step.inner} steps inside</span>}
        <span className="ml-auto shrink-0">
          {state === "ok" && <Check size={13} className="text-accent" />}
          {state === "error" && <X size={13} className="text-danger" />}
          {state === "denied" && <Ban size={13} className="text-warn" />}
          {state === "running" && <Loader2 size={13} className="animate-spin text-dim" />}
        </span>
      </button>
      {open && (
        <div className="mb-2 ml-8 mt-1 space-y-2">
          {step.denied && <p className="text-[12.5px] text-warn">{step.denied.reason}</p>}
          {edits.length > 0 ? (
            <DiffView edits={edits} />
          ) : step.use.name === "Bash" ? (
            <pre className="selectable overflow-auto whitespace-pre-wrap rounded-lg border border-line bg-[#121214] px-3 py-2 font-mono text-[12px] text-fg">$ {String(step.use.input.command ?? "")}</pre>
          ) : (
            <pre className="selectable max-h-48 overflow-auto rounded-lg border border-line bg-[#121214] px-3 py-2 font-mono text-[11.5px] text-dim">{JSON.stringify(step.use.input, null, 2)}</pre>
          )}
          {step.result && !(edits.length > 0 && !step.result.isError) && <Output text={step.result.content} error={step.result.isError} />}
        </div>
      )}
    </div>
  );
}

function WorkGroup({ steps, cwd, running, last }: { steps: Step[]; cwd: string; running: boolean; last: boolean }) {
  const active = running && last;
  const [open, setOpen] = useState(active);
  useEffect(() => {
    if (active) setOpen(true);
  }, [active]);
  const start = steps[0].ev.createdAt;
  const end = steps[steps.length - 1].ev.createdAt;
  return (
    <div className="my-1">
      <button onClick={() => setOpen((o) => !o)} className="flex items-center gap-1.5 py-1 text-[13px] text-dim hover:text-fg">
        <ChevronRight size={14} className={cx("transition", open && "rotate-90")} />
        {active ? <span className="shimmer">Working</span> : <span>Worked</span>}
        <span>· {steps.length} {steps.length === 1 ? "step" : "steps"}</span>
        {!active && end > start && <span>· {fmtDuration(end - start)}</span>}
      </button>
      {open && (
        <div className="ml-1.5 border-l border-line pl-3">
          {steps.map((s) => (
            <StepRow key={s.ev.id} step={s} cwd={cwd} running={running} />
          ))}
        </div>
      )}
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

export function Chat(props: { events: StoredEvent[]; delta: string; runningSince?: number; approvals: ApprovalRequest[]; cwd: string }) {
  const items = useMemo(() => buildItems(props.events), [props.events]);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const running = !!props.runningSince;

  useEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [items, props.delta, props.approvals.length, running]);

  const lastWork = [...items].reverse().find((i) => i.t === "work");

  return (
    <div
      ref={scroller}
      onScroll={(e) => {
        const el = e.currentTarget;
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
      }}
      className="min-h-0 flex-1 overflow-y-auto"
    >
      <div className="mx-auto w-full max-w-[860px] px-8 pb-10 pt-4">
        {items.map((it) => {
          switch (it.t) {
            case "user":
              return (
                <div key={it.ev.id} className="group mb-2 mt-6 flex flex-col items-end first:mt-2">
                  <div className="selectable max-w-[80%] whitespace-pre-wrap rounded-2xl bg-panel2 px-4 py-2.5 text-[14.5px] leading-relaxed">{it.text}</div>
                  <div className="mt-1 flex items-center gap-1 text-[11.5px] text-dim opacity-0 transition group-hover:opacity-100">
                    {fmtTime(it.ev.createdAt)} <CopyButton text={it.text} />
                  </div>
                </div>
              );
            case "text":
              return (
                <div key={it.ev.id} className="my-2 text-[14.5px]">
                  <Markdown text={it.text} />
                </div>
              );
            case "work":
              return <WorkGroup key={it.key} steps={it.steps} cwd={props.cwd} running={running} last={it === lastWork} />;
            case "result":
              return (
                <div key={it.ev.id} className="mb-2 mt-3 flex flex-wrap items-center gap-3 border-b border-line/60 pb-4 text-[12px] text-dim">
                  {it.data.ok ? (
                    <span>Completed in {fmtDuration(it.data.durationMs)}</span>
                  ) : (
                    <span className="flex items-center gap-1 text-danger"><CircleAlert size={13} /> Ended early{it.data.error ? `: ${it.data.error}` : ""}</span>
                  )}
                  {it.lastText && <CopyButton text={it.lastText} />}
                  <span className="flex items-center gap-1"><Database size={12} /> {fmtTokens(it.data.inputTokens + it.data.outputTokens + it.data.cacheReadTokens)} tok</span>
                  <span>{fmtTime(it.ev.createdAt)}</span>
                </div>
              );
            case "notice":
              return (
                <div key={it.ev.id} className={cx("my-3 flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-[13px]", it.error ? "border-danger/30 bg-danger/[0.06] text-danger" : "border-line text-muted")}>
                  {it.error && <CircleAlert size={15} className="mt-0.5 shrink-0" />}
                  <span className="selectable whitespace-pre-wrap">{it.text}</span>
                </div>
              );
          }
        })}
        {running && props.delta && (
          <div className="my-2 text-[14.5px]">
            <Markdown text={props.delta} />
          </div>
        )}
        {running && !props.delta && props.approvals.length === 0 && (
          <div className="my-3 flex items-center gap-2 text-[13px] text-dim">
            <span className="shimmer font-medium">Thinking</span> · <Elapsed since={props.runningSince!} />
          </div>
        )}
        {props.approvals.map((a) => (
          <div key={a.id} className="my-3">
            <ApprovalCard req={a} cwd={props.cwd} />
          </div>
        ))}
      </div>
    </div>
  );
}
