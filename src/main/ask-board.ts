/**
 * Questions offered to a token with the Ask grant.
 * The card is a display name, a platform, and the question. It has no user id.
 * The first reply wins. A second reply, or a reply after the question is closed, is an error.
 */

export const ASK_NOTIFICATION = "notifications/stream-cleric/ask-question";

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
  close(questionId: string): void;
}

type Waiter = (text: string | null) => void;

interface OpenQuestion {
  card: AskQuestionCard;
  answered: boolean;
  closed: boolean;
  text: string;
  waiters: Waiter[];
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
    if (!row || row.closed) return { ok: false, message: "That question is closed." };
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

  close(questionId: string): void {
    const row = this.open.get(questionId);
    if (!row || row.closed) return;
    row.closed = true;
    const waiters = row.waiters.splice(0);
    for (const waiter of waiters) waiter(null);
  }
}

function publicCard(card: AskQuestionCard): AskQuestionCard {
  return {
    questionId: card.questionId,
    displayName: card.displayName,
    platform: card.platform,
    question: card.question,
    persona: card.persona?.trim() ?? "",
  };
}
