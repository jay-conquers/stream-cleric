import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import {
  CHAT_ALWAYS_NOTE,
  DESK_TABS,
  GROUPS,
  platformGateNote,
  tabChosen,
  tabInBar,
  viewForGroup,
  type DeskNav,
  type DeskView,
  type TabSettings,
} from "../../shared/desk-tabs";
import type { PlatformSelection } from "../../shared/platform/selection";
import { CheckRow } from "./CheckRow";
import { SubNav } from "./SubNav";

export { GROUPS };

function menuPoint(event: ReactMouseEvent<HTMLButtonElement> | ReactKeyboardEvent<HTMLButtonElement>): { x: number; y: number } {
  if ("clientX" in event && event.clientX > 0) return place(event.clientX, event.clientY);
  const rect = event.currentTarget.getBoundingClientRect();
  return place(rect.left, rect.bottom);
}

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

/** Top bar jobs. Polls is its own button. Panels inside On stream stay on the row under it. */
export function DeskTabs({
  view,
  tabs,
  platforms,
  nav,
  onOpen,
  onHide,
  leading,
  before,
  after,
}: {
  view: DeskView;
  tabs: TabSettings;
  platforms: PlatformSelection;
  /** Last page in a group. On stream opens Overlay when this is missing. */
  nav?: DeskNav;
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

  const visible = DESK_TABS.filter((tab) => tabInBar(tabs, platforms, tab.id));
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
        const landing = viewForGroup(group.id, visible.map((tab) => tab.id), nav);
        return (
          <button
            key={group.id}
            type="button"
            data-testid={group.ids.length === 1 ? `desk-tab-${group.ids[0]}` : `desk-group-${group.id}`}
            className={activeGroup && group.id === activeGroup.id ? "text-button on" : "text-button"}
            onClick={() => {
              if (!landing || (activeGroup && group.id === activeGroup.id)) return;
              onOpen(landing);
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
        <SubNav
          label={activeGroup.label}
          className="desk-sub"
          testId="desk-sub"
          items={sub.map((tab) => ({ id: tab.view, label: tab.label }))}
          value={view}
          itemTestId={(itemView) => `desk-tab-${sub.find((tab) => tab.view === itemView)?.id ?? itemView}`}
          onChange={onOpen}
          onItemContextMenu={(itemView, event) => {
            const tab = sub.find((item) => item.view === itemView);
            if (!tab || tab.locked) return;
            event.preventDefault();
            const next = menuPoint(event);
            setMenu({ id: tab.id, x: next.x, y: next.y });
          }}
        />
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
  onToggle,
}: {
  tabs: TabSettings;
  platforms: PlatformSelection;
  onToggle: (id: string, shown: boolean) => void;
}) {
  return (
    <div className="tab-picker" data-testid="tab-picker">
      {DESK_TABS.map((tab) => {
        const note = platformGateNote(tab, tabs, platforms);
        return (
          <CheckRow key={tab.id} id={`tab-${tab.id}`} checked={tabChosen(tabs, tab.id)} disabled={tab.locked} onChange={(checked) => onToggle(tab.id, checked)}>
            {tab.label}
            {tab.locked ? <span className="count"> {CHAT_ALWAYS_NOTE}</span> : null}
            {tab.id === "events" ? <span className="count"> Channel points stay hidden while Twitch is off. Hiding Alerts &amp; sounds does not turn Run actions off.</span> : null}
            {note ? <span className="count"> {note}</span> : null}
          </CheckRow>
        );
      })}
    </div>
  );
}
