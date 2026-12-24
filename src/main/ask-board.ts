/**
 * Questions offered to a token with the Ask grant.
 * The card is a display name, a platform, and the question. It has no user id.
 * The name and the question are viewer text, so what leaves this board is
 * scrubbed the way every other agent-visible surface is.
 * The first reply wins. A second reply, or a reply after the question is closed, is an error.
 *
 * A question is offered to every connected session at once and names no
 * token, so whoever replies first is the answer. A close may say why it
 * closed and ask to be told about replies that arrive after it (#581).
 */

import { ASK_AGENT_LAPSE_MS, ASK_QUESTION_CHARS_MAX } from "../shared/ask-ai";
import { scrubPublicText } from "../shared/event-frame";

export const ASK_NOTIFICATION = "notifications/stream-cleric/ask-question";

/** The name on a card, at the cap a confirm sentence gives a chat name. */
const CARD_NAME_MAX = 80;

/** What a reply to a question the board no longer holds open is refused with. */
export const ASK_QUESTION_CLOSED = "That question is closed.";

/**
 * What a reply to an agent-backed question that lapsed is refused with. The
 * reply is then too late to be the answer, and it is not used.
 */
export const ASK_AGENT_LAPSED_MESSAGE = `That question lapsed: no reply arrived within ${ASK_AGENT_LAPSE_MS / 1000} seconds, so this reply is not used.`;

/** What a close leaves on its question: why a later reply is refused, and who is told when one arrives. */
export interface AskCloseOptions {
  /** The refusal a later reply gets, in place of the board's own. */
  message?: string;
  /** Called with the text of each reply that arrives after the close. */
  onDiscard?: (text: string) => void;
}

export interface AskQuestionCard {
  questionId: string;
  displayName: string;
  platform: string;
  question: string;
  /** The persona that should answer. Empty when an older card has none. */
  persona?: string;
}

export interface AskSeam {
  connected(): boolean;
  offer(card: AskQuestionCard): void;
  notify(card: AskQuestionCard): void;
  wait(questionId: string, timeoutMs: number): Promise<string | null>;
  close(questionId: string, after?: AskCloseOptions): void;
}

type Waiter = (text: string | null) => void;

interface OpenQuestion {
  card: AskQuestionCard;
  answered: boolean;
  closed: boolean;
  text: string;
  waiters: Waiter[];
  /** Set only by a close that gave a reason or asked to hear about later replies. */
  afterClose?: AskCloseOptions;
}

export class AskBoard implements AskSeam {
  private readonly open = new Map<string, OpenQuestion>();
  private connectedCheck: () => boolean = () => false;
  private notifier: (card: AskQuestionCard) => void = () => undefined;

  /** The session table registers itself so a question can see who is connected. */
  bind(connected: () => boolean, notify: (card: AskQuestionCard) => void): void {
    this.connectedCheck = connected;
    this.notifier = notify;
  }

  connected(): boolean {
    return this.connectedCheck();
  }

  offer(card: AskQuestionCard): void {
    const questionId = card.questionId.trim();
    if (!questionId) return;
    const existing = this.open.get(questionId);
    if (existing && !existing.answered && !existing.closed) return;
    if (existing) {
      const waiters = existing.waiters.splice(0);
      for (const waiter of waiters) waiter(null);
    }
    this.open.set(questionId, {
      card: publicCard({ ...card, questionId }),
      answered: false,
      closed: false,
      text: "",
      waiters: [],
    });
  }

  notify(card: AskQuestionCard): void {
    this.notifier(publicCard(card));
  }

  pending(): AskQuestionCard[] {
    const cards: AskQuestionCard[] = [];
    for (const row of this.open.values()) {
      if (row.answered || row.closed) continue;
      cards.push(publicCard(row.card));
    }
    return cards;
  }

  reply(questionId: string, text: string): { ok: true } | { ok: false; message: string } {
    const row = this.open.get(questionId.trim());
    const answer = text.trim();
    if (!row) return { ok: false, message: ASK_QUESTION_CLOSED };
    if (row.closed) {
      // The reply is discarded, and whoever closed the question is told, so
      // the discard is on record. What they do with that news may not turn
      // this refusal into a failure of its own.
      if (answer) {
        try {
          row.afterClose?.onDiscard?.(answer);
        } catch {
          // The refusal below is the same either way.
        }
      }
      return { ok: false, message: row.afterClose?.message ?? ASK_QUESTION_CLOSED };
    }
    if (row.answered) return { ok: false, message: "That question has already been answered." };
    if (!answer) return { ok: false, message: "That call is incomplete." };
    row.answered = true;
    row.text = answer;
    const waiters = row.waiters.splice(0);
    for (const waiter of waiters) waiter(answer);
    return { ok: true };
  }

  wait(questionId: string, timeoutMs: number): Promise<string | null> {
    const row = this.open.get(questionId);
    if (!row || row.closed) return Promise.resolve(null);
    if (row.answered) return Promise.resolve(row.text);
    return new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout>;
      const finish: Waiter = (text) => {
        clearTimeout(timer);
        resolve(text);
      };
      timer = setTimeout(() => {
        row.waiters = row.waiters.filter((waiter) => waiter !== finish);
        resolve(null);
      }, Math.max(1, timeoutMs));
      row.waiters.push(finish);
    });
  }

  /**
   * Ends a question with no answer. Its waiters are let go. `after` stays
   * with the question until the same id is offered again, so a reply that
   * arrives at any later time is still refused with the given reason and
   * still reported to `onDiscard`.
   */
  close(questionId: string, after?: AskCloseOptions): void {
    const row = this.open.get(questionId);
    if (!row || row.closed) return;
    row.closed = true;
    if (after) row.afterClose = after;
    const waiters = row.waiters.splice(0);
    for (const waiter of waiters) waiter(null);
  }
}

/**
 * The card as an assistant sees it, from pending() and from the push alike.
 * The name and the question pass the public scrub, then lose their Unicode
 * format characters (bidi controls, zero-width marks), so what a viewer typed
 * cannot spoof what the assistant reads. The question keeps the most Ask
 * itself accepts. The platform is one of a fixed few words, and the persona is
 * a name the streamer saved, so both only need a trim.
 */
function publicCard(card: AskQuestionCard): AskQuestionCard {
  return {
    questionId: card.questionId,
    displayName: cardText(card.displayName, CARD_NAME_MAX),
    platform: card.platform,
    question: cardText(card.question, ASK_QUESTION_CHARS_MAX),
    persona: card.persona?.trim() ?? "",
  };
}

function cardText(text: string, max: number): string {
  return scrubPublicText(text, max).replace(/\p{Cf}/gu, "").trim();
}
