import { platformLabel } from "../../shared/platform/selection";

/** Rumble is read-only: the card shows what the poll last saw, and editing stays off. */
export interface RumbleStreamContext {
  title: string;
  categoryName: string;
}

const EMPTY_RUMBLE: RumbleStreamContext = { title: "", categoryName: "" };

/**
 * The dashboard's read-only Rumble card, in the Stream info panel below the
 * editor the other platforms use. Rumble's official API cannot change the
 * title or category, so the card only reports what the last poll saw.
 */
export function RumbleStreamCard({ rumble = EMPTY_RUMBLE }: { rumble?: RumbleStreamContext }) {
  return (
    <article className="platform-card stream-card" data-testid="dashboard-stream-card-rumble">
      <header>
        <strong>{platformLabel("rumble")}</strong>
      </header>
      <p className="stream-card-title">{rumble.title || "No title set."}</p>
      <p className="stream-card-game">{rumble.categoryName || "No category set."}</p>
      <p className="form-note">Rumble is read-only — its official API can't change the title or category.</p>
    </article>
  );
}
