import { useEffect, type ReactNode } from "react";
import { X } from "lucide-react";
import { cx } from "../util";

export function Modal(props: { title: string; onClose: () => void; children: ReactNode; width?: number; footer?: ReactNode; icon?: ReactNode }) {
  const { onClose } = props;
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-6 backdrop-blur-[2px]" onMouseDown={onClose}>
      <div
        role="dialog"
        aria-label={props.title}
        className="flex max-h-[88vh] w-full flex-col overflow-hidden rounded-2xl border border-line bg-panel shadow-2xl shadow-black/60"
        style={{ maxWidth: props.width ?? 480 }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2.5 border-b border-line px-5 py-3.5">
          {props.icon}
          <h2 className="text-[15.5px] font-medium">{props.title}</h2>
          <button onClick={onClose} className="ml-auto rounded-md p-1 text-dim hover:bg-panel2 hover:text-fg" aria-label="Close">
            <X size={17} />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{props.children}</div>
        {props.footer && <div className="flex items-center justify-end gap-2 border-t border-line px-5 py-3">{props.footer}</div>}
      </div>
    </div>
  );
}

export function Button(props: {
  children: ReactNode;
  onClick?: () => void;
  kind?: "primary" | "secondary" | "ghost" | "danger";
  disabled?: boolean;
  busy?: boolean;
  type?: "button" | "submit";
  className?: string;
  title?: string;
  small?: boolean;
}) {
  const kind = props.kind ?? "secondary";
  return (
    <button
      type={props.type ?? "button"}
      title={props.title}
      onClick={props.onClick}
      disabled={props.disabled || props.busy}
      className={cx(
        "inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg font-medium transition disabled:cursor-not-allowed disabled:opacity-50",
        props.small ? "h-7 px-2.5 text-[12.5px]" : "h-8 px-3.5 text-[13px]",
        kind === "primary" && "bg-accent text-[#06281d] hover:brightness-110",
        kind === "secondary" && "border border-line bg-panel2/40 text-fg hover:bg-panel2",
        kind === "ghost" && "text-muted hover:bg-panel2 hover:text-fg",
        kind === "danger" && "bg-danger/90 text-white hover:bg-danger",
        props.className,
      )}
    >
      {props.busy && <span className="h-3 w-3 animate-spin rounded-full border-2 border-current border-t-transparent" />}
      {props.children}
    </button>
  );
}

export function Field(props: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-[12.5px] font-medium text-muted">{props.label}</span>
      {props.children}
      {props.hint && <span className="mt-1.5 block text-[12px] leading-relaxed text-dim">{props.hint}</span>}
    </label>
  );
}

export const inputClass =
  "h-9 w-full rounded-lg border border-line bg-bg/70 px-3 text-[13.5px] outline-none transition placeholder:text-dim focus:border-accent/60";

export function ErrorText({ children }: { children: ReactNode }) {
  if (!children) return null;
  return <p className="mt-3 rounded-lg border border-danger/30 bg-danger/[0.07] px-3 py-2 text-[12.5px] leading-relaxed text-danger">{children}</p>;
}
