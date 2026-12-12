/**
 * The poll graph on /overlay. Text is set as text, never as HTML.
 * The desk sends counts and a style. This file only paints them.
 * Horizontal bars are the original card. Vertical bars and the pie chart
 * use the same counts. Width, height, and pie dashes ease so a new vote
 * does not jump.
 */

import {
  POLL_GRAPH_EASE,
  parsePollGraphStyle,
  pollGraphColor,
  pollPieSlices,
  type PollPieSlice,
} from "../shared/poll-graph.ts";
import type { PollCard } from "../shared/polls.ts";

export type { PollCard };

const CARD = "box-sizing:border-box;width:100%;height:auto;display:flex;flex-direction:column;gap:6px;padding:10px 12px;border-radius:14px;background:rgba(8,12,24,0.82);color:#f7f4ec;font-family:sans-serif;overflow:hidden;";
const QUESTION = "font-weight:700;font-size:20px;line-height:1.2;text-shadow:0 1px 2px rgba(0,0,0,0.85);";
const FOOT = "font-size:14px;line-height:1.3;text-shadow:0 1px 2px rgba(0,0,0,0.85);";

export function pollCardVisible(card: PollCard | null, now: number): card is PollCard {
  if (!card || typeof card.question !== "string" || !card.question) return false;
  if (card.status === "ended") return now < card.holdUntil;
  return card.status === "running";
}

export function paintPollCard(root: HTMLElement, card: PollCard | null, now: number): void {
  if (!pollCardVisible(card, now)) {
    root.textContent = "";
    root.removeAttribute("data-poll-style");
    return;
  }
  const style = parsePollGraphStyle(card.style);
  if (root.getAttribute("data-poll-style") !== style) {
    root.textContent = "";
    root.setAttribute("data-poll-style", style);
  }
  if (style === "vertical") paintColumns(root, card, now);
  else if (style === "pie") paintPie(root, card, now);
  else paintBars(root, card, now);
}

function paintBars(root: HTMLElement, card: PollCard, now: number): void {
  const box = ensureFrame(root, "bars");
  box.question.textContent = card.question;
  paintBarRows(box.body, card);
  box.foot.textContent = footText(card, now);
}

function paintColumns(root: HTMLElement, card: PollCard, now: number): void {
  const box = ensureFrame(root, "columns");
  box.question.textContent = card.question;
  paintColumnRows(box.body, card);
  box.foot.textContent = footText(card, now);
}

function paintPie(root: HTMLElement, card: PollCard, now: number): void {
  const box = ensureFrame(root, "pie");
  box.question.textContent = card.question;
  paintPieBody(box.body, card);
  box.foot.textContent = footText(card, now);
}

function ensureFrame(root: HTMLElement, kind: "bars" | "columns" | "pie"): { question: HTMLElement; body: HTMLElement; foot: HTMLElement } {
  const current = root.firstElementChild;
  if (current instanceof HTMLElement && current.className === "poll-card" && current.getAttribute("data-kind") === kind) {
    const question = current.querySelector(".poll-question");
    const body = current.querySelector(".poll-body");
    const foot = current.querySelector(".poll-foot");
    if (question instanceof HTMLElement && body instanceof HTMLElement && foot instanceof HTMLElement) {
      return { question, body, foot };
    }
  }
  root.textContent = "";
  const card = document.createElement("div");
  card.className = "poll-card";
  card.setAttribute("data-kind", kind);
  card.style.cssText = CARD;
  const question = document.createElement("div");
  question.className = "poll-question";
  question.style.cssText = QUESTION;
  const body = document.createElement("div");
  body.className = "poll-body";
  if (kind === "bars") body.style.cssText = "display:flex;flex-direction:column;gap:4px;";
  else if (kind === "columns") body.className = "poll-body poll-columns";
  else body.className = "poll-body poll-pie";
  if (kind === "columns") {
    body.style.cssText = "display:flex;align-items:stretch;gap:8px;height:128px;";
  }
  if (kind === "pie") {
    body.style.cssText = "display:flex;align-items:center;gap:12px;min-height:0;";
  }
  const foot = document.createElement("div");
  foot.className = "poll-foot";
  foot.style.cssText = FOOT;
  card.append(question, body, foot);
  root.append(card);
  return { question, body, foot };
}

function paintBarRows(rows: HTMLElement, card: PollCard): void {
  const options = optionsOf(card);
  while (rows.childElementCount > options.length) rows.lastElementChild?.remove();
  for (let index = 0; index < options.length; index += 1) {
    const option = options[index];
    if (!option) continue;
    let row = rows.children[index];
    if (!(row instanceof HTMLElement)) {
      const made = document.createElement("div");
      made.style.cssText = "display:flex;align-items:center;gap:8px;font-size:15px;line-height:1.2;";
      const letter = document.createElement("span");
      letter.className = "poll-letter";
      letter.style.cssText = "width:1.4em;font-weight:700;";
      const label = document.createElement("span");
      label.className = "poll-label";
      label.style.cssText = "flex:0 1 34%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;";
      const track = document.createElement("span");
      track.className = "poll-track";
      track.style.cssText = "flex:1;height:12px;background:rgba(255,255,255,0.16);border-radius:8px;overflow:hidden;";
      const bar = document.createElement("span");
      bar.className = "poll-bar";
      bar.style.cssText = `display:block;height:100%;border-radius:8px;width:0;transition:width ${POLL_GRAPH_EASE};`;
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
    if (letter) letter.textContent = option.letter;
    if (label) label.textContent = option.text;
    const votes = optionVotes(option.votes);
    const percent = optionPercent(option.percent);
    if (bar instanceof HTMLElement) {
      bar.style.width = `${percent}%`;
      bar.style.background = option.leading ? "#e2b15a" : "#7eb6ff";
    }
    if (count) count.textContent = countLabel(votes, percent);
  }
}

function paintColumnRows(rows: HTMLElement, card: PollCard): void {
  const options = optionsOf(card);
  while (rows.childElementCount > options.length) rows.lastElementChild?.remove();
  for (let index = 0; index < options.length; index += 1) {
    const option = options[index];
    if (!option) continue;
    let column = rows.children[index];
    if (!(column instanceof HTMLElement)) {
      const made = document.createElement("div");
      made.className = "poll-column";
      made.style.cssText = "flex:1;min-width:0;display:flex;flex-direction:column;align-items:center;gap:4px;";
      const count = document.createElement("span");
      count.className = "poll-count";
      count.style.cssText = "font-size:12px;font-variant-numeric:tabular-nums;white-space:nowrap;";
      const track = document.createElement("span");
      track.className = "poll-track";
      track.style.cssText = "flex:1;width:100%;display:flex;align-items:flex-end;background:rgba(255,255,255,0.16);border-radius:8px;overflow:hidden;";
      const bar = document.createElement("span");
      bar.className = "poll-bar";
      bar.style.cssText = `display:block;width:100%;height:0;border-radius:8px 8px 0 0;transition:height ${POLL_GRAPH_EASE};`;
      track.append(bar);
      const letter = document.createElement("span");
      letter.className = "poll-letter";
      letter.style.cssText = "font-size:13px;font-weight:700;";
      const label = document.createElement("span");
      label.className = "poll-label";
      label.style.cssText = "width:100%;font-size:12px;text-align:center;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;";
      made.append(count, track, letter, label);
      rows.append(made);
      column = made;
    }
    if (!(column instanceof HTMLElement)) continue;
    const letter = column.querySelector(".poll-letter");
    const label = column.querySelector(".poll-label");
    const bar = column.querySelector(".poll-bar");
    const count = column.querySelector(".poll-count");
    if (letter) letter.textContent = option.letter;
    if (label) label.textContent = option.text;
    const votes = optionVotes(option.votes);
    const percent = optionPercent(option.percent);
    if (bar instanceof HTMLElement) {
      bar.style.height = `${percent}%`;
      bar.style.background = pollGraphColor(index);
      bar.style.boxShadow = option.leading ? "inset 0 0 0 2px #f7f4ec" : "none";
    }
    if (count) count.textContent = countLabel(votes, percent);
  }
}

function paintPieBody(body: HTMLElement, card: PollCard): void {
  const options = optionsOf(card);
  const { chart, legend } = pieFrame(body);
  const slices = pollPieSlices(options.map((option) => optionVotes(option.votes)));
  while (chart.childElementCount > slices.length) chart.lastElementChild?.remove();
  for (let index = 0; index < slices.length; index += 1) {
    const slice = slices[index];
    if (!slice) continue;
    paintSlice(sliceAt(chart, index), slice);
  }
  while (legend.childElementCount > options.length) legend.lastElementChild?.remove();
  for (let index = 0; index < options.length; index += 1) {
    const option = options[index];
    if (!option) continue;
    let row = legend.children[index];
    if (!(row instanceof HTMLElement)) {
      const made = document.createElement("div");
      made.className = "poll-legend-row";
      made.style.cssText = "display:flex;align-items:center;gap:6px;font-size:14px;line-height:1.2;min-width:0;";
      const swatch = document.createElement("span");
      swatch.className = "poll-swatch";
      swatch.style.cssText = "width:10px;height:10px;border-radius:2px;flex:none;";
      const letter = document.createElement("span");
      letter.className = "poll-letter";
      letter.style.cssText = "font-weight:700;flex:none;";
      const label = document.createElement("span");
      label.className = "poll-label";
      label.style.cssText = "flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;";
      const count = document.createElement("span");
      count.className = "poll-count";
      count.style.cssText = "flex:none;font-variant-numeric:tabular-nums;";
      made.append(swatch, letter, label, count);
      legend.append(made);
      row = made;
    }
    if (!(row instanceof HTMLElement)) continue;
    const swatch = row.querySelector(".poll-swatch");
    const letter = row.querySelector(".poll-letter");
    const label = row.querySelector(".poll-label");
    const count = row.querySelector(".poll-count");
    if (swatch instanceof HTMLElement) swatch.style.background = pollGraphColor(index);
    if (letter) letter.textContent = option.letter;
    if (label) label.textContent = option.text;
    if (count) count.textContent = countLabel(optionVotes(option.votes), optionPercent(option.percent));
  }
}

function pieFrame(body: HTMLElement): { chart: SVGElement; legend: HTMLElement } {
  const chart = body.querySelector(".poll-pie-chart");
  const legend = body.querySelector(".poll-legend");
  if (chart instanceof SVGElement && legend instanceof HTMLElement) return { chart, legend };
  body.textContent = "";
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "poll-pie-chart");
  svg.setAttribute("viewBox", "0 0 100 100");
  svg.setAttribute("aria-hidden", "true");
  svg.style.cssText = "width:42%;max-width:168px;height:auto;flex:0 0 auto;";
  const list = document.createElement("div");
  list.className = "poll-legend";
  list.style.cssText = "flex:1;min-width:0;display:flex;flex-direction:column;gap:4px;";
  body.append(svg, list);
  return { chart: svg, legend: list };
}

function sliceAt(chart: SVGElement, index: number): SVGElement {
  const current = chart.children[index];
  if (current instanceof SVGElement) return current;
  const wedge = document.createElementNS("http://www.w3.org/2000/svg", "circle");
  wedge.setAttribute("class", "poll-slice");
  wedge.setAttribute("cx", "50");
  wedge.setAttribute("cy", "50");
  wedge.setAttribute("r", "24");
  wedge.setAttribute("fill", "none");
  wedge.setAttribute("stroke-width", "48");
  wedge.setAttribute("pathLength", "100");
  wedge.style.transition = `stroke-dasharray ${POLL_GRAPH_EASE}, stroke-dashoffset ${POLL_GRAPH_EASE}`;
  chart.appendChild(wedge);
  return wedge;
}

function paintSlice(wedge: SVGElement, slice: PollPieSlice): void {
  wedge.setAttribute("stroke", slice.color);
  wedge.setAttribute("stroke-dasharray", `${slice.length} ${Math.max(0, tenth(100 - slice.length))}`);
  wedge.setAttribute("stroke-dashoffset", String(slice.offset));
}

function optionsOf(card: PollCard): PollCard["options"] {
  return Array.isArray(card.options) ? card.options : [];
}

function optionVotes(votes: number): number {
  return typeof votes === "number" && votes > 0 ? Math.round(votes) : 0;
}

function optionPercent(percent: number): number {
  return typeof percent === "number" && percent > 0 ? Math.max(0, Math.min(100, Math.round(percent))) : 0;
}

function countLabel(votes: number, percent: number): string {
  return `${votes} · ${percent}%`;
}

function footText(card: PollCard, now: number): string {
  if (card.status === "ended") return typeof card.headline === "string" ? card.headline : "";
  return `${clock(card.endsAt, now)} left`;
}

function clock(endsAt: number, now: number): string {
  const sec = Math.max(0, Math.ceil(((typeof endsAt === "number" ? endsAt : now) - now) / 1000));
  const minutes = Math.floor(sec / 60);
  const seconds = sec % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function tenth(value: number): number {
  return Math.round(value * 10) / 10;
}
