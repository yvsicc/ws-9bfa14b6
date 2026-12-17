import { useState } from "react";
import type { PublicUser } from "../../../shared/types";
import { cx } from "../util";

/** Each person gets a steady colour, and their Claude wears the same one. */
const HUES = ["#7aa7ff", "#f59e8b", "#c4a5ff", "#f5c26b", "#6fd3e8", "#f08fc0", "#9bd77a", "#ffa36c"];
export const ME_COLOR = "#4fd1a5";

export function colorFor(userId: string, me?: string | null) {
  if (me && userId === me) return ME_COLOR;
  let h = 0;
  for (const c of userId) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return HUES[h % HUES.length];
}

export function Avatar({ user, size = 24, me, online, className }: { user: Pick<PublicUser, "id" | "login" | "avatarUrl">; size?: number; me?: string | null; online?: boolean; className?: string }) {
  const [broken, setBroken] = useState(false);
  const color = colorFor(user.id, me);
  return (
    <span className={cx("relative inline-flex shrink-0", className)} style={{ width: size, height: size }} title={`@${user.login}`}>
      {user.avatarUrl && !broken ? (
        <img src={user.avatarUrl} alt="" onError={() => setBroken(true)} className="h-full w-full rounded-full object-cover" draggable={false} />
      ) : (
        <span
          className="flex h-full w-full items-center justify-center rounded-full font-semibold uppercase"
          style={{ background: color + "26", color, fontSize: Math.max(9, size * 0.42) }}
        >
          {user.login.slice(0, 1)}
        </span>
      )}
      {online !== undefined && (
        <span
          className={cx("absolute -bottom-px -right-px rounded-full border-2 border-side", online ? "bg-accent" : "bg-[#4a4a52]")}
          style={{ width: Math.max(8, size * 0.36), height: Math.max(8, size * 0.36) }}
        />
      )}
    </span>
  );
}

/** A small Claude mark in its person's colour. */
export function ClaudeAvatar({ userId, me, size = 24 }: { userId: string; me?: string | null; size?: number }) {
  const color = colorFor(userId, me);
  return (
    <span className="inline-flex shrink-0 items-center justify-center rounded-lg" style={{ width: size, height: size, background: color + "1f" }}>
      <svg width={size * 0.62} height={size * 0.62} viewBox="0 0 24 24" fill="none" aria-hidden>
        <path d="M12 2.5l2.2 6.3 6.3 2.2-6.3 2.2L12 19.5l-2.2-6.3L3.5 11l6.3-2.2L12 2.5z" fill={color} />
      </svg>
    </span>
  );
}

export function AvatarStack({ users, me, online, max = 4, size = 20 }: { users: Pick<PublicUser, "id" | "login" | "avatarUrl">[]; me?: string | null; online?: string[]; max?: number; size?: number }) {
  const shown = users.slice(0, max);
  return (
    <span className="flex items-center">
      {shown.map((u, i) => (
        <span key={u.id} className={cx("rounded-full ring-2 ring-side", i > 0 && "-ml-1.5")}>
          <Avatar user={u} size={size} me={me} online={online ? online.includes(u.id) : undefined} />
        </span>
      ))}
      {users.length > max && <span className="ml-1 text-[11px] text-dim">+{users.length - max}</span>}
    </span>
  );
}
