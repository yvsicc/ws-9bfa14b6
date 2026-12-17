import { CheckCircle2, CircleAlert, Info } from "lucide-react";
import type { Toast } from "../state";
import { cx } from "../util";

export function Toasts({ toasts }: { toasts: Toast[] }) {
  return (
    <div className="pointer-events-none fixed right-5 top-14 z-[60] flex w-[360px] flex-col gap-2">
      {toasts.map((t) => (
        <div
          key={t.id}
          role="status"
          className={cx(
            "pointer-events-auto flex items-start gap-2.5 rounded-xl border bg-panel px-3.5 py-2.5 text-[13px] shadow-xl shadow-black/40",
            t.kind === "error" ? "border-danger/40" : t.kind === "success" ? "border-accent/40" : "border-line",
          )}
        >
          {t.kind === "error" ? <CircleAlert size={15} className="mt-0.5 shrink-0 text-danger" /> : t.kind === "success" ? <CheckCircle2 size={15} className="mt-0.5 shrink-0 text-accent" /> : <Info size={15} className="mt-0.5 shrink-0 text-muted" />}
          <span className="leading-relaxed">{t.message}</span>
        </div>
      ))}
    </div>
  );
}
