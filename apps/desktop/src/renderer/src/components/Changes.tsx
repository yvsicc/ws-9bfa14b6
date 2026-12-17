import { useMemo, useState } from "react";
import { ChevronRight, FilePen, FilePlus } from "lucide-react";
import type { EventData, StoredEvent } from "../../../shared/types";
import { cx, relPath } from "../util";

type Use = Extract<EventData, { kind: "tool_use" }>;
export interface FileEdit {
  file: string;
  before: string;
  after: string;
  created: boolean;
}

const str = (v: unknown) => (typeof v === "string" ? v : "");

export function editsOf(use: Use): FileEdit[] {
  const i = use.input;
  if (use.name === "Edit") return [{ file: str(i.file_path), before: str(i.old_string), after: str(i.new_string), created: false }];
  if (use.name === "MultiEdit" && Array.isArray(i.edits))
    return (i.edits as Record<string, unknown>[]).map((e) => ({ file: str(i.file_path), before: str(e.old_string), after: str(e.new_string), created: false }));
  if (use.name === "Write") return [{ file: str(i.file_path), before: "", after: str(i.content), created: true }];
  if (use.name === "NotebookEdit") return [{ file: str(i.notebook_path), before: "", after: str(i.new_source), created: false }];
  return [];
}

type Line = { t: " " | "-" | "+"; s: string };

/** Small line diff (longest common subsequence). Big inputs fall back to "all removed, all added". */
export function diffLines(a: string, b: string): Line[] {
  const A = a ? a.split("\n") : [];
  const B = b ? b.split("\n") : [];
  if (A.length * B.length > 250_000) return [...A.map((s) => ({ t: "-" as const, s })), ...B.map((s) => ({ t: "+" as const, s }))];
  const n = A.length, m = B.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out: Line[] = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (A[i] === B[j]) { out.push({ t: " ", s: A[i] }); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) out.push({ t: "-", s: A[i++] });
    else out.push({ t: "+", s: B[j++] });
  }
  while (i < n) out.push({ t: "-", s: A[i++] });
  while (j < m) out.push({ t: "+", s: B[j++] });
  return out;
}

export function DiffView({ edits, max = 400 }: { edits: FileEdit[]; max?: number }) {
  return (
    <div className="selectable overflow-hidden rounded-lg border border-line bg-[#121214] font-mono text-[12px] leading-[1.55]">
      {edits.map((e, k) => {
        const lines = diffLines(e.before, e.after);
        const shown = lines.slice(0, max);
        return (
          <div key={k} className={cx(k > 0 && "border-t border-dashed border-line")}>
            {shown.map((l, idx) => (
              <div
                key={idx}
                className={cx(
                  "whitespace-pre-wrap px-3",
                  l.t === "+" && "bg-accent/[0.09] text-[#9ff0d3]",
                  l.t === "-" && "bg-danger/[0.09] text-[#fca5a5]",
                  l.t === " " && "text-dim",
                )}
              >
                <span className="mr-2 select-none opacity-60">{l.t}</span>
                {l.s || " "}
              </div>
            ))}
            {lines.length > max && <div className="px-3 py-1 text-dim">… {lines.length - max} more lines</div>}
          </div>
        );
      })}
    </div>
  );
}

export function changedFiles(events: StoredEvent[]) {
  const failed = new Set<string>();
  for (const e of events) if (e.data.kind === "tool_result" && e.data.isError) failed.add(e.data.toolUseId);
  const map = new Map<string, { edits: FileEdit[]; created: boolean; last: number }>();
  for (const e of events) {
    const d = e.data;
    if (d.kind !== "tool_use" || failed.has(d.id)) continue;
    for (const ed of editsOf(d)) {
      // Plan files live in Claude Code's own folder, not the project.
      if (!ed.file || /[\\/]\.claude[\\/]plans[\\/]/.test(ed.file)) continue;
      const cur = map.get(ed.file) ?? { edits: [], created: false, last: 0 };
      cur.edits.push(ed);
      cur.created ||= ed.created && cur.edits.length === 1;
      cur.last = e.createdAt;
      map.set(ed.file, cur);
    }
  }
  return [...map.entries()].sort((a, b) => b[1].last - a[1].last);
}

function Stat({ edits }: { edits: FileEdit[] }) {
  let add = 0, del = 0;
  for (const e of edits) for (const l of diffLines(e.before, e.after)) { if (l.t === "+") add++; else if (l.t === "-") del++; }
  return (
    <span className="font-mono text-[11.5px]">
      <span className="text-accent">+{add}</span> <span className="text-danger">−{del}</span>
    </span>
  );
}

export function Changes({ events, cwd }: { events: StoredEvent[]; cwd: string }) {
  const files = useMemo(() => changedFiles(events), [events]);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  if (!files.length)
    return <div className="flex flex-1 items-center justify-center text-[13.5px] text-dim">No file changes in this session yet.</div>;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto max-w-[960px] space-y-2 px-8 py-5">
        <p className="mb-3 text-[12.5px] text-dim">
          {files.length} {files.length === 1 ? "file" : "files"} changed by Claude in this session. Commands Claude ran can change files too, and those aren't listed here.
        </p>
        {files.map(([file, info]) => {
          const isOpen = open[file] ?? files.length <= 3;
          return (
            <div key={file} className="overflow-hidden rounded-xl border border-line bg-panel">
              <button onClick={() => setOpen((o) => ({ ...o, [file]: !isOpen }))} className="flex w-full items-center gap-2 px-3.5 py-2.5 text-left hover:bg-panel2">
                <ChevronRight size={14} className={cx("text-dim transition", isOpen && "rotate-90")} />
                {info.created ? <FilePlus size={14} className="text-accent" /> : <FilePen size={14} className="text-muted" />}
                <span className="truncate font-mono text-[12.5px]">{relPath(file, cwd)}</span>
                <span className="ml-auto flex items-center gap-3">
                  <span className="text-[11.5px] text-dim">{info.edits.length} {info.edits.length === 1 ? "edit" : "edits"}</span>
                  <Stat edits={info.edits} />
                </span>
              </button>
              {isOpen && (
                <div className="border-t border-line p-2.5">
                  <DiffView edits={info.edits} />
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
