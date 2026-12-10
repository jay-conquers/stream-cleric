/**
 * Poll card for /overlay when the layout editor is off.
 * The layout shell paints the same card inside a Poll widget instead.
 */

import { paintPollCard, pollCardVisible, type PollCard } from "./poll-card.ts";

declare const scTokenSocketPath: string;

const root = document.createElement("div");
root.id = "poll-fallback";
root.style.position = "absolute";
root.style.left = "50%";
root.style.bottom = "8%";
root.style.transform = "translateX(-50%)";
root.style.width = "680px";
root.style.maxWidth = "86%";
root.style.zIndex = "6";
root.style.pointerEvents = "none";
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
