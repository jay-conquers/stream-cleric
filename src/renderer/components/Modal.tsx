import { useEffect, useRef, type ReactNode } from "react";

/**
 * The desk's one modal shell, modeled on KickRelayNotice: a `.modal-back`
 * scrim around a `.modal` panel with dialog semantics. Focus moves to the
 * first focusable control when the modal opens, and Escape calls `onClose`
 * when the caller offers one (a dialog that must be answered, like the MCP
 * confirm, passes no `onClose` and cannot be escaped out of).
 */
export function Modal({
  labelledBy,
  testId,
  className,
  onClose,
  children,
}: {
  labelledBy?: string;
  testId?: string;
  /** Extra class on the panel, next to `modal` (e.g. `modal-pin`). */
  className?: string;
  onClose?: () => void;
  children?: ReactNode;
}) {
  const panelRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    const focusable = panel.querySelector<HTMLElement>(
      "button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])",
    );
    (focusable ?? panel).focus();
  }, []);

  useEffect(() => {
    if (!onClose) return;
    function onKey(event: KeyboardEvent): void {
      if (event.key === "Escape") onClose?.();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="modal-back" role="presentation">
      <section
        ref={panelRef}
        className={className ? `modal ${className}` : "modal"}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        data-testid={testId}
        tabIndex={-1}
      >
        {children}
      </section>
    </div>
  );
}
