import type { ReactNode } from "react";
import { DESK_TABS, GROUPS, tabInBar, viewForGroup, type DeskNav, type DeskView } from "../../shared/desk-tabs";
import type { PlatformSelection } from "../../shared/platform/selection";
import { SubNav } from "./SubNav";

export { GROUPS };

/** Top bar jobs. Panels inside On stream stay on the row under it. */
export function DeskTabs({
  view,
  platforms,
  nav,
  onOpen,
  leading,
  before,
  after,
}: {
  view: DeskView;
  platforms: PlatformSelection;
  /** Last page in a group. On stream opens Overlay when this is missing. */
  nav?: DeskNav;
  onOpen: (view: DeskView) => void;
  /** Brand and status, on the main row. */
  leading?: ReactNode;
  /** Pin and other controls that sit before the job buttons. */
  before?: ReactNode;
  /** Settings and other controls that sit after the job buttons. */
  after?: ReactNode;
}) {
  const visible = DESK_TABS.filter((tab) => tabInBar(platforms, tab.id));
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
        />
      ) : null}
    </>
  );
}
