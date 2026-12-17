import { useMemo, useState } from "react";
import { ChevronRight, FilePen, FilePlus, FileMinus, FileSymlink } from "lucide-react";
import { cx } from "../util";

interface PFile {
  path: string;
  oldPath: string | null;
  status: "added" | "modified" | "deleted" | "renamed";
  lines: { t: "+" | "-" | " " | "@"; s: string }[];
  add: number;
  del: number;
  binary: boolean;
}

/** Splits a git patch into files and lines for display. */
export function readPatch(patch: string): PFile[] {
  const files: PFile[] = [];
  let cur: PFile | null = null;
  let inHunk = false;
  for (const line of patch.split("\n")) {
    if (line.startsWith("diff --git ")) {
      const m = line.match(/^diff --git a\/(.+?) b\/(.+)$/);
      cur = { path: m?.[2] ?? line.slice(11), oldPath: m?.[1] ?? null, status: "modified", lines: [], add: 0, del: 0, binary: false };
      files.push(cur);
      inHunk = false;
      continue;
    }
    if (!cur) continue;
    if (line.startsWith("@@")) {
      inHunk = true;
      cur.lines.push({ t: "@", s: line.replace(/^@@ [^@]+ @@ ?/, "") });
      continue;
    }
    if (!inHunk) {
      if (line.startsWith("new file mode")) cur.status = "added";
      else if (line.startsWith("deleted file mode")) cur.status = "deleted";
      else if (line.startsWith("rename to ")) {
        cur.status = "renamed";
        cur.path = line.slice(10);
      } else if (line.startsWith("rename from ")) cur.oldPath = line.slice(12);
      else if (line.startsWith("GIT binary patch") || /^Binary files .* differ$/.test(line)) cur.binary = true;
      continue;
    }
    if (line.startsWith("+")) {
      cur.lines.push({ t: "+", s: line.slice(1) });
      cur.add++;
    } else if (line.startsWith("-")) {
      cur.lines.push({ t: "-", s: line.slice(1) });
      cur.del++;
    } else if (line.startsWith(" ")) cur.lines.push({ t: " ", s: line.slice(1) });
  }
  return files;
}

const ICON = { added: FilePlus, modified: FilePen, deleted: FileMinus, renamed: FileSymlink };

export function PatchView({ patch, open: openAll = false, max = 600 }: { patch: string; open?: boolean; max?: number }) {
  const files = useMemo(() => readPatch(patch), [patch]);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  if (!files.length) return <p className="text-[12.5px] text-dim">No changes.</p>;
  return (
    <div className="space-y-1.5">
      {files.map((f) => {
        const Icon = ICON[f.status];
        const isOpen = open[f.path] ?? (openAll || files.length === 1);
        const shown = f.lines.slice(0, max);
        return (
          <div key={f.path} className="overflow-hidden rounded-lg border border-line bg-[#121214]">
            <button onClick={() => setOpen((o) => ({ ...o, [f.path]: !isOpen }))} className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-panel2/60">
              <ChevronRight size={13} className={cx("shrink-0 text-dim transition", isOpen && "rotate-90")} />
              <Icon size={13} className={cx("shrink-0", f.status === "added" ? "text-accent" : f.status === "deleted" ? "text-danger" : "text-muted")} />
              <span className="truncate font-mono text-[12px]">
                {f.status === "renamed" && f.oldPath ? `${f.oldPath} → ` : ""}
                {f.path}
              </span>
              <span className="ml-auto shrink-0 font-mono text-[11px]">
                <span className="text-accent">+{f.add}</span> <span className="text-danger">−{f.del}</span>
              </span>
            </button>
            {isOpen && (
              <div className="selectable max-h-[460px] overflow-auto border-t border-line font-mono text-[12px] leading-[1.55]">
                {f.binary && <div className="px-3 py-2 text-dim">Binary file</div>}
                {shown.map((l, i) =>
                  l.t === "@" ? (
                    <div key={i} className="bg-[#1b1f2a] px-3 py-0.5 text-[11px] text-[#8fa4c9]">
                      {l.s || "…"}
                    </div>
                  ) : (
                    <div
                      key={i}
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
                  ),
                )}
                {f.lines.length > max && <div className="px-3 py-1 text-dim">… {f.lines.length - max} more lines</div>}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
