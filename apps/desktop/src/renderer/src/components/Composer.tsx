import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowUp, Square, Plus } from "lucide-react";
import { api } from "../api";
import { cx, relPath } from "../util";

export interface Mentionable {
  handle: string;
  label: string;
  kind: "person" | "claude" | "group";
  icon?: ReactNode;
}

export function Composer(props: {
  placeholder: string;
  cwd: string | null;
  running?: boolean;
  disabled?: boolean;
  autoFocus?: boolean;
  onSubmit: (text: string) => void;
  onStop?: () => void;
  onTyping?: () => void;
  mentionables?: Mentionable[];
  left?: ReactNode;
  right?: ReactNode;
  /** Let the person send while Claude works (team sessions: messages to the team). */
  sendWhileRunning?: boolean;
}) {
  const [text, setText] = useState("");
  const [caret, setCaret] = useState(0);
  const [pick, setPick] = useState(0);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const ref = useRef<HTMLTextAreaElement>(null);
  const lastTyping = useRef(0);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "0px";
    el.style.height = Math.min(el.scrollHeight, 260) + "px";
  }, [text]);

  useEffect(() => {
    if (props.autoFocus) ref.current?.focus();
  }, [props.autoFocus]);

  // @-mention suggestions for the word being typed.
  const partial = useMemo(() => {
    const before = text.slice(0, caret);
    const m = before.match(/(^|[\s(])@([\w-]*)$/);
    return m ? { query: m[2].toLowerCase(), start: before.length - m[2].length - 1 } : null;
  }, [text, caret]);
  const suggestions = useMemo(() => {
    if (!partial || !props.mentionables?.length) return [];
    if (dismissed === `${partial.start}`) return [];
    const q = partial.query;
    return props.mentionables
      .filter((m) => !q || m.handle.toLowerCase().startsWith(q) || m.label.toLowerCase().includes(q))
      .slice(0, 7);
  }, [partial, props.mentionables, dismissed]);

  useEffect(() => {
    setPick(0);
  }, [partial?.query]);

  const insert = (m: Mentionable) => {
    if (!partial) return;
    const next = text.slice(0, partial.start) + "@" + m.handle + " " + text.slice(caret);
    setText(next);
    const pos = partial.start + m.handle.length + 2;
    requestAnimationFrame(() => {
      ref.current?.setSelectionRange(pos, pos);
      setCaret(pos);
      ref.current?.focus();
    });
  };

  const blocked = (props.running && !props.sendWhileRunning) || props.disabled;
  const submit = () => {
    const t = text.trim();
    if (!t || blocked) return;
    props.onSubmit(t);
    setText("");
    setCaret(0);
  };

  const attach = async () => {
    if (!props.cwd) return;
    const files = await api.pickFiles(props.cwd);
    if (!files.length) return;
    const refs = files.map((f) => "@" + relPath(f, props.cwd!)).join(" ");
    setText((t) => (t ? t.replace(/\s*$/, " ") : "") + refs + " ");
    ref.current?.focus();
  };

  return (
    <div className="@container relative rounded-[22px] border border-line bg-panel shadow-[0_8px_40px_-12px_rgba(0,0,0,0.6)] transition focus-within:border-[#3a3a41]">
      {suggestions.length > 0 && (
        <div className="absolute bottom-full left-3 z-40 mb-2 w-[300px] overflow-hidden rounded-xl border border-line bg-panel p-1 shadow-2xl shadow-black/50" role="listbox">
          {suggestions.map((m, i) => (
            <button
              key={m.handle}
              role="option"
              aria-selected={i === pick}
              onMouseDown={(e) => {
                e.preventDefault();
                insert(m);
              }}
              onMouseEnter={() => setPick(i)}
              className={cx("flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left", i === pick ? "bg-panel2" : "")}
            >
              {m.icon}
              <span className="text-[13px] text-fg">@{m.handle}</span>
              <span className="ml-auto truncate text-[11.5px] text-dim">{m.label}</span>
            </button>
          ))}
        </div>
      )}
      <textarea
        ref={ref}
        value={text}
        rows={2}
        onChange={(e) => {
          setText(e.target.value);
          setCaret(e.target.selectionStart ?? e.target.value.length);
          setDismissed(null);
          const now = Date.now();
          if (props.onTyping && e.target.value && now - lastTyping.current > 2500) {
            lastTyping.current = now;
            props.onTyping();
          }
        }}
        onSelect={(e) => setCaret(e.currentTarget.selectionStart ?? 0)}
        onKeyDown={(e) => {
          if (suggestions.length) {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setPick((p) => (p + 1) % suggestions.length);
              return;
            }
            if (e.key === "ArrowUp") {
              e.preventDefault();
              setPick((p) => (p - 1 + suggestions.length) % suggestions.length);
              return;
            }
            if (e.key === "Enter" || e.key === "Tab") {
              e.preventDefault();
              insert(suggestions[pick]);
              return;
            }
            if (e.key === "Escape") {
              e.preventDefault();
              setDismissed(`${partial?.start}`);
              return;
            }
          }
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            submit();
          }
        }}
        placeholder={props.placeholder}
        aria-label="Message"
        className="block w-full resize-none bg-transparent px-5 pt-4 pb-1 text-[14.5px] leading-relaxed outline-none placeholder:text-dim"
      />
      <div className="flex min-w-0 items-center gap-1 px-2.5 pb-2.5">
        <button
          onClick={attach}
          disabled={!props.cwd}
          title={props.cwd ? "Mention files" : "Pick a folder first"}
          aria-label="Mention files"
          className="flex h-8 w-8 items-center justify-center rounded-full text-muted hover:bg-panel2 hover:text-fg disabled:opacity-40"
        >
          <Plus size={17} />
        </button>
        {props.left}
        <div className="ml-auto flex items-center gap-1">
          {props.right}
          {props.running && !(props.sendWhileRunning && text.trim()) ? (
            <button onClick={props.onStop} title="Stop Claude" aria-label="Stop Claude" className="ml-1 flex h-9 w-9 items-center justify-center rounded-full bg-fg text-bg hover:opacity-90">
              <Square size={13} fill="currentColor" />
            </button>
          ) : (
            <button
              onClick={submit}
              disabled={!text.trim() || blocked}
              title="Send (Enter)"
              aria-label="Send"
              className={cx(
                "ml-1 flex h-9 w-9 items-center justify-center rounded-full transition",
                text.trim() && !blocked ? "bg-accent text-[#06281d] hover:brightness-110" : "bg-panel2 text-dim",
              )}
            >
              <ArrowUp size={18} strokeWidth={2.4} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
