import type { MouseEvent as ReactMouseEvent } from "react";

/**
 * The desk's sub-navigation row (`.events-sub` / `.bot-sub` / `.ask-sub`
 * share one style): a nav of text buttons where the current page carries
 * the `on` class and `aria-current`. Each view keeps its own test-id shape
 * through `itemTestId`.
 */
export function SubNav<Id extends string>({
  label,
  className,
  testId,
  items,
  value,
  itemTestId,
  onChange,
  onItemContextMenu,
}: {
  label: string;
  /** The shared sub-nav class for this surface, e.g. `events-sub`. */
  className: string;
  testId?: string;
  items: readonly { id: Id; label: string }[];
  value: Id;
  itemTestId?: (id: Id) => string;
  onChange: (id: Id) => void;
  /** Right-click on an item (the desk tab bar's hide menu). */
  onItemContextMenu?: (id: Id, event: ReactMouseEvent) => void;
}) {
  return (
    <nav className={className} aria-label={label} data-testid={testId}>
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          data-testid={itemTestId?.(item.id)}
          className={value === item.id ? "text-button on" : "text-button"}
          aria-current={value === item.id ? "page" : undefined}
          onClick={() => onChange(item.id)}
          onContextMenu={onItemContextMenu ? (event) => onItemContextMenu(item.id, event) : undefined}
        >
          {item.label}
        </button>
      ))}
    </nav>
  );
}
