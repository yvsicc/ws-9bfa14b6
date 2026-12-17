/** Two linked loops: two people, one session. */
export function LogoMark({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden>
      <rect x="3" y="7" width="16" height="16" rx="6" stroke="#4fd1a5" strokeWidth="3" />
      <rect x="13" y="9" width="16" height="16" rx="6" stroke="#ececef" strokeWidth="3" />
      <path d="M 14.553 7.204 A 6 6 0 0 1 18.977 13.523" stroke="#4fd1a5" strokeWidth="3" />
    </svg>
  );
}

export function Logo() {
  return (
    <div className="flex items-center gap-2">
      <LogoMark />
      <span className="text-[19px] font-semibold tracking-tight">adapt</span>
      <span className="rounded-md border border-accent/40 px-1.5 py-px font-mono text-[10px] uppercase tracking-wider text-accent">preview</span>
    </div>
  );
}
