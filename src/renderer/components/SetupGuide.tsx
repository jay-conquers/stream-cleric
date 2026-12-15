import { dashboardSetup } from "../../shared/dashboard";
import type { DeskView } from "../../shared/desk-tabs";
import type { AuthState, ConnectionStatus } from "../../shared/types";

/**
 * The dashboard's first-run state: while the desk is untouched (nothing
 * connected, bot not in, no alerts on), this guide replaces the usual
 * top-of-page flow with the four steps that get a first stream ready,
 * each jumping to the page where the step gets done. It disappears on its
 * own once setup has started — the readiness checklist is the guide from
 * then on.
 */
export function SetupGuide({
  status,
  auth,
  enabledIds,
  botConnected,
  enabledAlertCount,
  titles,
  onOpenView,
}: {
  status: ConnectionStatus;
  auth: AuthState;
  enabledIds: readonly string[];
  botConnected: boolean | null;
  enabledAlertCount: number;
  titles: readonly string[];
  onOpenView: (view: DeskView) => void;
}) {
  const setup = dashboardSetup({
    status,
    auth,
    enabledIds,
    bot: botConnected === null ? null : { connected: botConnected },
    enabledAlertCount,
    titles,
  });
  if (!setup.show) return null;
  return (
    <section className="dash-panel setup-guide" data-testid="dashboard-setup-guide">
      <div className="dash-panel-head">
        <h3>Let's get your first stream ready</h3>
      </div>
      <p className="dashboard-note">Four steps, each a couple of minutes. This guide steps aside as soon as you start.</p>
      <ol className="setup-steps">
        {setup.steps.map((step) => (
          <li key={step.id} className={step.done ? "ok" : "todo"}>
            <span className="check-mark" aria-hidden="true">
              {step.done ? "✓" : "○"}
            </span>
            <span className="setup-step-copy">
              <span className="check-label">{step.label}</span>
              <span className="check-detail">{step.detail}</span>
            </span>
            <button type="button" className="ghost" onClick={() => onOpenView(step.view)}>
              Open
            </button>
          </li>
        ))}
      </ol>
    </section>
  );
}
