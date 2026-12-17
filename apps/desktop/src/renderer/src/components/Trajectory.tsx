import { useState } from "react";
import { ChevronRight } from "lucide-react";
import type { StoredEvent } from "../../../shared/types";
import { cx, fmtTime } from "../util";
import { toolInfo } from "./toolSummary";

const badge: Record<string, string> = {
  user: "bg-panel2 text-fg",
  assistant: "bg-accent/15 text-accent",
  tool_use: "bg-[#2a2440] text-[#c4b5fd]",
  tool_result: "bg-[#1f2a3a] text-[#93c5fd]",
  permission: "bg-warn/15 text-warn",
  result: "bg-panel2 text-muted",
  error: "bg-danger/15 text-danger",
  system: "bg-panel2 text-muted",
};
const label: Record<string, string> = {
  user: "you", assistant: "claude", tool_use: "tool call", tool_result: "tool output", permission: "permission", result: "turn end", error: "error", system: "note",
};

function summary(e: StoredEvent, cwd: string): string {
  const d = e.data;
  switch (d.kind) {
    case "user": case "assistant": return d.text.replace(/\s+/g, " ").slice(0, 160);
    case "tool_use": { const i = toolInfo(d.name, d.input, cwd); return `${d.name} · ${i.target || i.verb}`; }
    case "tool_result": return (d.isError ? "Error: " : "") + d.content.replace(/\s+/g, " ").slice(0, 160);
    case "permission": return `${d.decision === "allowed" ? "Allowed" : "Denied"} ${d.name} (by ${d.by === "you" ? "you" : "the rules"}): ${d.reason}`;
    case "result": return `${d.ok ? "Done" : "Ended early"} · ${d.numTurns} turns · ${Math.round(d.durationMs / 1000)}s · in ${d.inputTokens} / out ${d.outputTokens} / cache ${d.cacheReadTokens} tokens`;
    case "error": return d.message;
    case "system": return d.text;
  }
}

/** Everything that happened, in order, including helper agents and every permission decision. */
export function Trajectory({ events, cwd }: { events: StoredEvent[]; cwd: string }) {
  const [open, setOpen] = useState<Record<number, boolean>>({});
  if (!events.length) return <div className="flex flex-1 items-center justify-center text-[13.5px] text-dim">Nothing yet.</div>;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto max-w-[960px] px-8 py-5">
        {events.map((e) => {
          const nested = "parent" in e.data && !!e.data.parent;
          return (
            <div key={e.id} className={cx("border-b border-line/50", nested && "pl-6")}>
              <button onClick={() => setOpen((o) => ({ ...o, [e.id]: !o[e.id] }))} className="flex w-full items-center gap-3 py-2 text-left hover:bg-panel/60">
                <ChevronRight size={13} className={cx("shrink-0 text-dim transition", open[e.id] && "rotate-90")} />
                <span className="w-12 shrink-0 font-mono text-[11px] text-dim">{fmtTime(e.createdAt)}</span>
                <span className={cx("shrink-0 rounded px-1.5 py-px font-mono text-[10.5px] uppercase tracking-wide", badge[e.data.kind])}>{nested ? "helper · " : ""}{label[e.data.kind]}</span>
                <span className="truncate text-[12.5px] text-muted">{summary(e, cwd)}</span>
              </button>
              {open[e.id] && (
                <pre className="selectable mb-2 ml-8 max-h-[480px] overflow-auto whitespace-pre-wrap rounded-lg border border-line bg-[#121214] p-3 font-mono text-[11.5px] text-muted">
                  {JSON.stringify(e.data, null, 2)}
                </pre>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
