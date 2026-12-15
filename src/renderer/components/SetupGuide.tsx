import { useEffect } from "react";
import { dashboardSetup } from "../../shared/dashboard";
import type { DeskView } from "../../shared/desk-tabs";
import type { AuthState, ConnectionStatus } from "../../shared/types";

/**
 * The dashboard's first-run state. Until a platform is connected this
 * guide is the page: the dashboard hides Tonight, the checklist, and the
 * poll form. Each step jumps to the page where it gets done. Once a
 * platform is connected the guide steps aside and the checklist takes over.
 */
export function SetupGuide({
  status,
  auth,
  enabledIds,
  botConnected,
  enabledAlertCount,
  titles,
  onOpenView,
  focusFirstStep = false,
  onFocusHandled,
}: {
  status: ConnectionStatus;
  auth: AuthState;
  enabledIds: readonly string[];
  botConnected: boolean | null;
  enabledAlertCount: number;
  titles: readonly string[];
  onOpenView: (view: DeskView) => void;
  /** After Skip on the first-run screen, put the keyboard on the next step. */
  focusFirstStep?: boolean;
  onFocusHandled?: () => void;
}) {
  const setup = dashboardSetup({
    status,
    auth,
    enabledIds,
    bot: botConnected === null ? null : { connected: botConnected },
    enabledAlertCount,
    titles,
  });
  const current = setup.steps.find((step) => !step.done);
  useEffect(() => {
    if (!focusFirstStep || !setup.show) return;
    onFocusHandled?.();
  }, [focusFirstStep, setup.show, onFocusHandled]);
  if (!setup.show) return null;
  return (
    <section className="dash-panel setup-guide" data-testid="dashboard-setup-guide">
      <div className="dash-panel-head">
        <h3>Let's get your first stream ready</h3>
      </div>
      <p className="dashboard-note">Four steps, each a couple of minutes. This guide is the page until a platform is connected.</p>
      <ol className="setup-steps">
        {setup.steps.map((step) => {
          const next = step.id === current?.id;
          return (
            <li key={step.id} className={step.done ? "ok" : next ? "todo is-current" : "todo"} data-setup-step={step.id}>
              <span className="check-mark" aria-hidden="true">
                {step.done ? "✓" : "○"}
              </span>
              <span className="setup-step-copy">
                <span className="check-label">{step.label}</span>
                <span className="check-detail">{step.detail}</span>
              </span>
              <button
                type="button"
                className={next ? "primary" : "ghost"}
                autoFocus={focusFirstStep && next}
                onClick={() => onOpenView(step.view)}
              >
                Open
              </button>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
