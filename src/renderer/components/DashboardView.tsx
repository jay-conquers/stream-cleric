import type { ReactNode } from "react";
import type { ChatMessage } from "../../shared/types";
import type { DeskModerationAction, ModerationOffer } from "../../shared/moderation";
import { ChatFeed } from "./ChatFeed";

/**
 * The desk's home screen: stream panels in the main area, the unified chat
 * column on the right. The chat column is here from the start so the
 * dashboard can stay up during a stream; the panels that fill the main
 * area (readiness, stream info, tonight, quick actions, polls) land in
 * later changes. Chat itself stays one click away in the tab bar.
 */
export function DashboardView({
  messages,
  enabledIds,
  offerFor,
  onModerate,
  composer,
}: {
  messages: ChatMessage[];
  enabledIds: readonly string[];
  offerFor: (message: ChatMessage) => ModerationOffer;
  onModerate: (message: ChatMessage, command: { action: DeskModerationAction; seconds?: number }) => Promise<void>;
  composer: ReactNode;
}) {
  return (
    <div className="workspace dashboard">
      <section className="dashboard-main">
        <h2 className="dashboard-title">Dashboard</h2>
        <p className="dashboard-note">Your stream at a glance. Chat stays on the right.</p>
      </section>
      <section className="chat-column dashboard-chat">
        <ChatFeed messages={messages} enabledIds={enabledIds} offerFor={offerFor} onModerate={onModerate} />
        {composer}
      </section>
    </div>
  );
}
