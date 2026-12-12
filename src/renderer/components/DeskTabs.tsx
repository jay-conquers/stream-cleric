import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  CHAT_ALWAYS_NOTE,
  DESK_TABS,
  platformGateNote,
  tabChosen,
  tabInBar,
  type DeskView,
  type TabSettings,
} from "../../shared/desk-tabs";
import type { PlatformSelection } from "../../shared/platform/selection";
import { CheckRow } from "./CheckRow";

function place(x: number, y: number): { x: number; y: number } {
  const maxX = Math.max(8, window.innerWidth - 180);
  const maxY = Math.max(8, window.innerHeight - 72);
  return {
    x: Math.min(Math.max(8, x), maxX),
    y: Math.min(Math.max(8, y), maxY),
  };
}

/** Right-click menu for a tab the user can hide. Chat has no button here. */
export function HideTabMenu({ x, y, onHide }: { x: number; y: number; onHide: () => void }) {
  return (
    <div
      className="tab-menu"
      style={{ left: x, top: y }}
      role="menu"
      data-testid="hide-tab-menu"
      onMouseDown={(event) => event.stopPropagation()}
    >
      <button type="button" role="menuitem" data-testid="hide-tab" onClick={onHide}>
        Hide tab
      </button>
    </div>
  );
}

/** Top-bar groups, in bar order. A hideable tab missing from every group never gets a button. */
export const GROUPS: { id: string; label: string; ids: string[] }[] = [
  { id: "chat", label: "Chat", ids: ["chat"] },
  { id: "polls", label: "Polls", ids: ["polls"] },
  { id: "on-stream", label: "On stream", ids: ["redeems", "event-alerts", "sound-timers", "overlay", "tts", "ask", "actions"] },
  { id: "bot", label: "Bot", ids: ["bot"] },
  { id: "channel", label: "Channel", ids: ["stream"] },
];

/** Top bar jobs. Polls is its own button. Panels inside On stream stay on the row under it. */
export function DeskTabs({
  view,
  tabs,
  platforms,
  actionsEnabled = false,
  onOpen,
  onHide,
  leading,
  before,
  after,
}: {
  view: DeskView;
  tabs: TabSettings;
  platforms: PlatformSelection;
  actionsEnabled?: boolean;
  onOpen: (view: DeskView) => void;
  onHide: (id: string) => void;
  /** Brand and status, on the main row. */
  leading?: ReactNode;
  /** Pin and other controls that sit before the job buttons. */
  before?: ReactNode;
  /** Settings and other controls that sit after the job buttons. */
  after?: ReactNode;
}) {
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menu) return;
    function onPointer(event: MouseEvent): void {
      const target = event.target;
      if (target instanceof Node && menuRef.current?.contains(target)) return;
      setMenu(null);
    }
    function onKey(event: KeyboardEvent): void {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setMenu(null);
    }
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [menu]);

  const gate = { actions: actionsEnabled };
  const visible = DESK_TABS.filter((tab) => tabInBar(tabs, platforms, tab.id, gate));
  const activeTab = DESK_TABS.find((tab) => tab.view === view);
  // Settings is not a tab in these groups. Falling back to Chat made that
  // button look selected and ignored the click that should leave Settings.
  const activeGroup = view === "settings"
    ? null
    : (GROUPS.find((group) => activeTab && group.ids.includes(activeTab.id)) ?? GROUPS[0]!);
  const sub = activeGroup && activeGroup.ids.length > 1
    ? visible.filter((tab) => activeGroup.ids.includes(tab.id))
    : [];
  const groups = GROUPS.filter((group) => visible.some((tab) => group.ids.includes(tab.id))).map((group) => {
        const first = visible.find((tab) => group.ids.includes(tab.id));
        return (
          <button
            key={group.id}
            type="button"
            data-testid={group.ids.length === 1 ? `desk-tab-${group.ids[0]}` : `desk-group-${group.id}`}
            className={activeGroup && group.id === activeGroup.id ? "text-button on" : "text-button"}
            onClick={() => {
              if (!first || (activeGroup && group.id === activeGroup.id)) return;
              onOpen(first.view);
            }}
          >
            {group.label}
          </button>
        );
      });
  return (
    <>
      <div className="topbar-main">
        {leading}
        <div className="top-actions">
          {before}
          {groups}
          {after}
        </div>
      </div>
      {activeGroup && sub.length > 0 ? (
        <nav className="desk-sub" aria-label={activeGroup.label} data-testid="desk-sub">
          {sub.map((tab) => (
            <button
              key={tab.id}
              type="button"
              data-testid={`desk-tab-${tab.id}`}
              className={view === tab.view ? "text-button on" : "text-button"}
              aria-current={view === tab.view ? "page" : undefined}
              onClick={() => onOpen(tab.view)}
              onContextMenu={tab.locked ? undefined : (event) => {
                event.preventDefault();
                const next = place(event.clientX, event.clientY);
                setMenu({ id: tab.id, x: next.x, y: next.y });
              }}
            >
              {tab.label}
            </button>
          ))}
        </nav>
      ) : null}
      {menu ? (
        <div ref={menuRef} className="tab-menu-host">
          <HideTabMenu
            x={menu.x}
            y={menu.y}
            onHide={() => {
              onHide(menu.id);
              setMenu(null);
            }}
          />
        </div>
      ) : null}
    </>
  );
}

/** Settings list. Checked means the tab stays in the bar. Chat is checked and locked. */
export function TabPicker({
  tabs,
  platforms,
  actionsEnabled = false,
  onToggle,
}: {
  tabs: TabSettings;
  platforms: PlatformSelection;
  actionsEnabled?: boolean;
  onToggle: (id: string, shown: boolean) => void;
}) {
  return (
    <div className="tab-picker" data-testid="tab-picker">
      {DESK_TABS.filter((tab) => tab.id !== "actions" || actionsEnabled).map((tab) => {
        const note = platformGateNote(tab, tabs, platforms);
        return (
          <CheckRow key={tab.id} id={`tab-${tab.id}`} checked={tabChosen(tabs, tab.id)} disabled={tab.locked} onChange={(checked) => onToggle(tab.id, checked)}>
            {tab.label}
            {tab.locked ? <span className="count"> {CHAT_ALWAYS_NOTE}</span> : null}
            {tab.id === "actions" ? <span className="count"> Hiding this does not stop them. Turn them off with Run actions under Settings, Chat.</span> : null}
            {note ? <span className="count"> {note}</span> : null}
          </CheckRow>
        );
      })}
    </div>
  );
}
