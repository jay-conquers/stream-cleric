/**
 * The poll card on /overlay. Text is set as text, never as HTML.
 * The desk sends counts. This file only paints them.
 */

import type { PollCard } from "../shared/polls.ts";

export type { PollCard };

const CARD = "box-sizing:border-box;width:100%;height:auto;display:flex;flex-direction:column;gap:8px;padding:14px 16px;border-radius:14px;background:rgba(8,12,24,0.82);color:#f7f4ec;font-family:sans-serif;overflow:hidden;";
const QUESTION = "font-weight:700;font-size:26px;line-height:1.2;text-shadow:0 1px 2px rgba(0,0,0,0.85);";
const FOOT = "font-size:18px;line-height:1.3;text-shadow:0 1px 2px rgba(0,0,0,0.85);";

export function pollCardVisible(card: PollCard | null, now: number): card is PollCard {
  if (!card || typeof card.question !== "string" || !card.question) return false;
  if (card.status === "ended") return now < card.holdUntil;
  return card.status === "running";
}

export function paintPollCard(root: HTMLElement, card: PollCard | null, now: number): void {
  if (!pollCardVisible(card, now)) {
    root.textContent = "";
    return;
  }
  const box = ensureBox(root);
  box.question.textContent = card.question;
  paintRows(box.rows, card);
  box.foot.textContent = card.status === "ended" ? card.headline : `${clock(card.endsAt, now)} left`;
}

function ensureBox(root: HTMLElement): { question: HTMLElement; rows: HTMLElement; foot: HTMLElement } {
  const current = root.firstElementChild;
  if (current instanceof HTMLElement && current.className === "poll-card") {
    const question = current.querySelector(".poll-question");
    const rows = current.querySelector(".poll-rows");
    const foot = current.querySelector(".poll-foot");
    if (question instanceof HTMLElement && rows instanceof HTMLElement && foot instanceof HTMLElement) {
      return { question, rows, foot };
    }
  }
  root.textContent = "";
  const card = document.createElement("div");
  card.className = "poll-card";
  card.style.cssText = CARD;
  const question = document.createElement("div");
  question.className = "poll-question";
  question.style.cssText = QUESTION;
  const rows = document.createElement("div");
  rows.className = "poll-rows";
  rows.style.cssText = "display:flex;flex-direction:column;gap:6px;";
  const foot = document.createElement("div");
  foot.className = "poll-foot";
  foot.style.cssText = FOOT;
  card.append(question, rows, foot);
  root.append(card);
  return { question, rows, foot };
}

function paintRows(rows: HTMLElement, card: PollCard): void {
  const options = Array.isArray(card.options) ? card.options : [];
  while (rows.childElementCount > options.length) rows.lastElementChild?.remove();
  for (let index = 0; index < options.length; index += 1) {
    const option = options[index];
    if (!option) continue;
    let row = rows.children[index];
    if (!(row instanceof HTMLElement)) {
      const made = document.createElement("div");
      made.style.cssText = "display:flex;align-items:center;gap:8px;font-size:18px;line-height:1.2;";
      const letter = document.createElement("span");
      letter.className = "poll-letter";
      letter.style.cssText = "width:1.4em;font-weight:700;";
      const label = document.createElement("span");
      label.className = "poll-label";
      label.style.cssText = "flex:0 1 34%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;";
      const track = document.createElement("span");
      track.className = "poll-track";
      track.style.cssText = "flex:1;height:14px;background:rgba(255,255,255,0.16);border-radius:8px;overflow:hidden;";
      const bar = document.createElement("span");
      bar.className = "poll-bar";
      bar.style.cssText = "display:block;height:100%;border-radius:8px;";
      track.append(bar);
      const count = document.createElement("span");
      count.className = "poll-count";
      count.style.cssText = "width:5.2em;text-align:right;font-variant-numeric:tabular-nums;";
      made.append(letter, label, track, count);
      rows.append(made);
      row = made;
    }
    if (!(row instanceof HTMLElement)) continue;
    const letter = row.querySelector(".poll-letter");
    const label = row.querySelector(".poll-label");
    const bar = row.querySelector(".poll-bar");
    const count = row.querySelector(".poll-count");
    if (letter) letter.textContent = typeof option.letter === "string" ? option.letter : "";
    if (label) label.textContent = typeof option.text === "string" ? option.text : "";
    const votes = typeof option.votes === "number" && option.votes > 0 ? Math.round(option.votes) : 0;
    const percent = typeof option.percent === "number" && option.percent > 0 ? Math.max(0, Math.min(100, Math.round(option.percent))) : 0;
    if (bar instanceof HTMLElement) {
      bar.style.width = `${percent}%`;
      bar.style.background = option.leading ? "#e2b15a" : "#7eb6ff";
    }
    if (count) count.textContent = `${votes} · ${percent}%`;
  }
}

function clock(endsAt: number, now: number): string {
  const sec = Math.max(0, Math.ceil(((typeof endsAt === "number" ? endsAt : now) - now) / 1000));
  const minutes = Math.floor(sec / 60);
  const seconds = sec % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}
