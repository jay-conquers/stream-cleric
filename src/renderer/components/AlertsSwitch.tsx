/** Channel points and actions are one alerts area. Hiding either tab still hides that half. */
export function AlertsSwitch({
  current,
  actionsEnabled,
  onOpen,
}: {
  current: "redeems" | "actions";
  actionsEnabled: boolean;
  onOpen: (view: "redeems" | "actions") => void;
}) {
  if (!actionsEnabled) return null;
  return (
    <div className="form-actions" data-testid="alerts-switch">
      <button type="button" className={current === "redeems" ? "primary" : "ghost"} onClick={() => onOpen("redeems")}>
        Channel points
      </button>
      {actionsEnabled ? (
        <button type="button" className={current === "actions" ? "primary" : "ghost"} onClick={() => onOpen("actions")}>
          When something happens
        </button>
      ) : null}
    </div>
  );
}
