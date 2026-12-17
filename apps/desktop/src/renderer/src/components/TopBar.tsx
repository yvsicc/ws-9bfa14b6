import type { ReactNode } from "react";
import { PanelLeft } from "lucide-react";
import { isMac } from "../api";
import { cx } from "../util";

/** Draggable strip at the top of the main area. Leaves room for window buttons. */
export function TopBar(props: { sidebarOpen: boolean; onOpenSidebar: () => void; children?: ReactNode; right?: ReactNode }) {
  return (
    <div className={cx("drag flex h-[52px] shrink-0 items-center gap-3 pr-3", props.sidebarOpen ? "pl-5" : isMac ? "pl-[84px]" : "pl-3", !isMac && "pr-[150px]")}>
      {!props.sidebarOpen && (
        <button onClick={props.onOpenSidebar} className="rounded-md p-1.5 text-dim hover:bg-panel2 hover:text-fg" title="Show sidebar">
          <PanelLeft size={17} />
        </button>
      )}
      <div className="flex min-w-0 flex-1 items-center gap-3">{props.children}</div>
      {props.right}
    </div>
  );
}
