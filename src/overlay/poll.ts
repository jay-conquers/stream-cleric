/**
 * Poll graph for /overlay when the layout editor is off.
 * The layout shell paints the same graph inside a Poll widget instead.
 * With no widget, the graph sits in the bottom-left corner.
 */

import { applyPollFallbackBox } from "../shared/poll-graph.ts";
import { paintPollCard, pollCardVisible, type PollCard } from "./poll-card.ts";
import { applyTicketRefresh, socketStatusProbePath, withSocketTicket } from "../shared/page-tickets.ts";
import { socketFailureAction } from "../shared/overlay-auth-recovery.ts";

declare const scTokenSocketPath: string;
declare const scTokenTickets: Record<string, string>;

const root = document.createElement("div");
root.id = "poll-fallback";
applyPollFallbackBox(root);
root.style.display = "none";
document.body.append(root);

var scTickets: Record<string, string> = scTokenTickets;
let card: PollCard | null = null;
let clock = 0;
let reconnectTimer = 0;
let attempt = 0;
let lastReloadAt = 0;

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

function scheduleReconnect(): void {
  if (reconnectTimer) return;
  attempt += 1;
  const wait = Math.min(15_000, 500 * 2 ** (Math.max(1, Math.min(8, attempt)) - 1));
  reconnectTimer = window.setTimeout(function () {
    reconnectTimer = 0;
    connect();
  }, wait);
}

async function refuse(): Promise<void> {
  let status: number | null = null;
  try {
    const probe = await fetch(socketStatusProbePath(scTokenSocketPath, "polls", scTickets), { cache: "no-store" });
    status = probe.status;
  } catch {
    status = null;
  }
  const framed = window.parent !== window;
  const plan = socketFailureAction({ framed, status, now: Date.now(), lastReloadAt });
  if (plan.action === "reload") {
    lastReloadAt = plan.reloadAt ?? Date.now();
    location.reload();
    return;
  }
  if (plan.action === "bubble") {
    try { if (framed) window.parent.postMessage({ type: "sc-auth-failed" }, window.location.origin); } catch {}
    return;
  }
  scheduleReconnect();
}

function connect(): void {
  let opened = false;
  const socket = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + withSocketTicket(scTokenSocketPath, "polls", scTickets));
  socket.onopen = () => {
    opened = true;
    attempt = 0;
  };
  socket.onmessage = (event) => {
    let payload: { type?: string; poll?: PollCard | null };
    try {
      payload = JSON.parse(String(event.data)) as { type?: string; poll?: PollCard | null };
    } catch {
      return;
    }
    if (applyTicketRefresh(scTickets, payload)) return;
    if (!payload || payload.type !== "poll") return;
    card = payload.poll ?? null;
    render();
  };
  socket.onerror = () => {
    // The close handler makes the decision once the attempt is over.
  };
  socket.onclose = () => {
    if (!opened) {
      void refuse();
      return;
    }
    scheduleReconnect();
  };
}

connect();
