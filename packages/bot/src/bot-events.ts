import type { NormalizedChatMessage } from "../../../src/shared/platform/types.ts";
import type { BotEventFrame, BotEventSnapshot, BotStreamState } from "../../../src/shared/bot-events.ts";

/** The bot's own recent chat window, matching the server's `/api/chat/recent` cap. */
export const BOT_EVENT_RECENT_MAX = 200;

/**
 * The bot-side end of the overlay bridge (Wave D, chat slice).
 *
 * One instance lives on the bot service. Chat handling hands it the message
 * as it arrives; the HTTP feed subscribes for frames. It never awaits, never
 * starts work on its own, and a listener that throws is dropped without
 * disturbing chat. The recent list is the bot's own history, capped so a
 * long-running process cannot grow it without bound.
 */
export class BotEventFeed {
  private recent: NormalizedChatMessage[] = [];
  private stream: BotStreamState | null = null;
  private readonly listeners = new Set<(frame: BotEventFrame) => void>();

  noteChat(message: NormalizedChatMessage): void {
    this.recent.push(message);
    if (this.recent.length > BOT_EVENT_RECENT_MAX) {
      this.recent.splice(0, this.recent.length - BOT_EVENT_RECENT_MAX);
    }
    this.emit({ type: "chat", message });
  }

  /** Emits only on a real change. Unknown state (null) clears the stored state without a frame. */
  noteStream(state: BotStreamState | null): void {
    const next = state ? JSON.stringify(state) : "";
    const previous = this.stream ? JSON.stringify(this.stream) : "";
    if (next === previous) return;
    this.stream = state;
    if (state) this.emit({ type: "stream", state });
  }

  snapshot(): BotEventSnapshot {
    return {
      type: "snapshot",
      messages: this.recent.slice(),
      ...(this.stream ? { stream: this.stream } : {}),
    };
  }

  subscribe(listener: (frame: BotEventFrame) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(frame: BotEventFrame): void {
    for (const listener of this.listeners) {
      try {
        listener(frame);
      } catch {
        // A feed consumer must never be able to break chat handling.
      }
    }
  }
}
