/**
 * Poll graph for /overlay when the layout editor is off.
 * The layout shell paints the same graph inside a Poll widget instead.
 * With no widget, the graph sits in the bottom-left corner.
 */

import { applyPollFallbackBox } from "../shared/poll-graph.ts";
import { paintPollCard, pollCardVisible, type PollCard } from "./poll-card.ts";

declare const scTokenSocketPath: string;

const root = document.createElement("div");
root.id = "poll-fallback";
applyPollFallbackBox(root);
root.style.display = "none";
document.body.append(root);

let card: PollCard | null = null;
let clock = 0;

function render(): void {
  const now = Date.now();
  const show = pollCardVisible(card, now);
  root.style.display = show ? "block" : "none";
  if (show) paintPollCard(root, card, now);
  else root.textContent = "";
  if (show && !clock) clock = window.setInterval(render, 250);
  if (!show && clock) {
    window.clearInterval(clock);
    clock = 0;
  }
}

const socket = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + scTokenSocketPath);
socket.onmessage = (event) => {
  let payload: { type?: string; poll?: PollCard | null };
  try {
    payload = JSON.parse(String(event.data)) as { type?: string; poll?: PollCard | null };
  } catch {
    return;
  }
  if (!payload || payload.type !== "poll") return;
  card = payload.poll ?? null;
  render();
};
