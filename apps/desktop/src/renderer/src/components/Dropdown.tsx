import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown, Check } from "lucide-react";
import { cx } from "../util";

export interface Option<T extends string> {
  value: T;
  label: string;
  hint?: string;
  icon?: ReactNode;
}

export function Dropdown<T extends string>(props: {
  value: T;
  options: Option<T>[];
  onChange: (v: T) => void;
  icon?: ReactNode;
  title?: string;
  up?: boolean;
  align?: "left" | "right";
  disabled?: boolean;
  /** Show only the icon when the composer is narrow. */
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const current = props.options.find((o) => o.value === props.value);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", esc);
    };
  }, [open]);
  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        title={props.title ?? current?.label}
        disabled={props.disabled}
        onClick={() => setOpen((o) => !o)}
        aria-label={current?.label}
        className="flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2 text-[13px] text-muted transition hover:bg-panel2 hover:text-fg disabled:opacity-50"
      >
        {props.icon ?? current?.icon}
        <span className={props.compact ? "hidden @min-[46rem]:inline" : undefined}>{current?.label}</span>
        <ChevronDown size={13} className="opacity-60" />
      </button>
      {open && (
        <div
          className={cx(
            "absolute z-50 min-w-[220px] rounded-xl border border-line bg-panel p-1 shadow-2xl shadow-black/50",
            props.up ? "bottom-full mb-1.5" : "top-full mt-1.5",
            props.align === "right" ? "right-0" : "left-0",
          )}
        >
          {props.options.map((o) => (
            <button
              key={o.value}
              type="button"
              onClick={() => {
                props.onChange(o.value);
                setOpen(false);
              }}
              className="flex w-full items-start gap-2 rounded-lg px-2.5 py-2 text-left hover:bg-panel2"
            >
              <span className="mt-0.5 w-4 shrink-0 text-accent">{o.value === props.value && <Check size={14} />}</span>
              <span className="min-w-0">
                <span className="block text-[13px] text-fg">{o.label}</span>
                {o.hint && <span className="block text-[12px] leading-snug text-dim">{o.hint}</span>}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
