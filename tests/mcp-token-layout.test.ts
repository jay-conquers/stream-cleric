import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const cssPath = path.join("src", "renderer", "styles.css");

interface Compound {
  tag: string | null;
  classes: string[];
}

interface Element {
  tag: string;
  classes: string[];
}

interface Rule {
  selector: string;
  body: string;
  index: number;
}

interface Winner {
  selector: string;
  value: string;
  specificity: [number, number, number];
}

/** The token card: <ul class="scope-list mcp-tokens"> <li class="mcp-token"> … </li> </ul> */
const TOKEN_ITEM_CHAIN: Element[] = [
  { tag: "li", classes: ["mcp-token"] },
  { tag: "ul", classes: ["scope-list", "mcp-tokens"] },
  { tag: "div", classes: ["settings"] },
  { tag: "body", classes: [] },
  { tag: "html", classes: [] },
];

/** The token card's warning/detail text is rendered as <p class="count">. */
const TOKEN_PARAGRAPH_CHAIN: Element[] = [
  { tag: "p", classes: ["count"] },
  ...TOKEN_ITEM_CHAIN,
];

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

/** Drop at-rules (including media queries) so only unconditional rules compete. */
function stripAtRules(css: string): string {
  let out = "";
  let index = 0;
  while (index < css.length) {
    const at = css.indexOf("@", index);
    if (at === -1) {
      out += css.slice(index);
      break;
    }
    out += css.slice(index, at);
    const open = css.indexOf("{", at);
    if (open === -1) break;
    let depth = 0;
    let cursor = open;
    for (; cursor < css.length; cursor += 1) {
      if (css[cursor] === "{") depth += 1;
      else if (css[cursor] === "}") {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    index = cursor + 1;
  }
  return out;
}

function rules(css: string): Rule[] {
  const cleaned = stripAtRules(stripComments(css));
  const found: Rule[] = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let match: RegExpExecArray | null;
  let index = 0;
  while ((match = re.exec(cleaned)) !== null) {
    found.push({ selector: match[1].trim(), body: match[2], index });
    index += 1;
  }
  return found;
}

function splitSelectorList(selector: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < selector.length; i += 1) {
    const char = selector[i];
    if (char === "(") depth += 1;
    else if (char === ")") depth -= 1;
    else if (char === "," && depth === 0) {
      parts.push(selector.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(selector.slice(start).trim());
  return parts.filter(Boolean);
}

function parseCompound(text: string): Compound {
  const tagMatch = text.match(/^([a-zA-Z][\w-]*|\*)/);
  const tag = tagMatch ? tagMatch[1].toLowerCase() : null;
  const classes = [...text.matchAll(/\.([\w-]+)/g)].map((m) => m[1]);
  return { tag, classes };
}

function tokenizeSelector(selector: string): { compounds: Compound[]; combinators: string[] } {
  const bits = selector
    .replace(/\s*([>+~])\s*/g, " $1 ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const compounds: Compound[] = [];
  const combinators: string[] = [];
  for (const bit of bits) {
    if (bit === ">" || bit === "+" || bit === "~") {
      combinators.push(bit);
    } else {
      compounds.push(parseCompound(bit));
      if (compounds.length > 1 && combinators.length < compounds.length - 1) combinators.push(" ");
    }
  }
  return { compounds, combinators };
}

function compoundMatches(element: Element, compound: Compound): boolean {
  if (compound.tag && compound.tag !== "*" && compound.tag !== element.tag) return false;
  return compound.classes.every((cls) => element.classes.includes(cls));
}

function selectorMatchesChain(selector: string, chain: Element[]): boolean {
  const { compounds, combinators } = tokenizeSelector(selector);
  if (compounds.length === 0) return false;
  if (!compoundMatches(chain[0], compounds[compounds.length - 1])) return false;
  let index = 0;
  for (let compoundIndex = compounds.length - 2; compoundIndex >= 0; compoundIndex -= 1) {
    const combinator = combinators[compoundIndex] ?? " ";
    if (combinator === ">") {
      index += 1;
      if (index >= chain.length || !compoundMatches(chain[index], compounds[compoundIndex])) return false;
    } else {
      let found = false;
      for (let ancestor = index + 1; ancestor < chain.length; ancestor += 1) {
        if (compoundMatches(chain[ancestor], compounds[compoundIndex])) {
          index = ancestor;
          found = true;
          break;
        }
      }
      if (!found) return false;
    }
  }
  return true;
}

function specificity(selector: string): [number, number, number] {
  const ids = [...selector.matchAll(/#[\w-]+/g)].length;
  const classes = [...selector.matchAll(/\.[\w-]+/g)].length;
  const attributes = [...selector.matchAll(/\[[^\]]*\]/g)].length;
  const pseudoClasses = [...selector.matchAll(/(?<!:):(?!:)[\w-]+(?:\([^)]*\))?/g)].length;
  const pseudoElements = [...selector.matchAll(/::[\w-]+/g)].length;
  const stripped = selector
    .replace(/#[\w-]+/g, " ")
    .replace(/\.[\w-]+/g, " ")
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/::[\w-]+/g, " ")
    .replace(/:[\w-]+(?:\([^)]*\))?/g, " ")
    .replace(/[>+~*]/g, " ");
  const elements = stripped.split(/\s+/).filter((part) => /^[a-zA-Z][\w-]*$/.test(part)).length;
  return [ids, classes + attributes + pseudoClasses, elements + pseudoElements];
}

function compareSpecificity(a: [number, number, number], b: [number, number, number]): number {
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

function declarationValue(body: string, property: string): string | null {
  let value: string | null = null;
  for (const declaration of body.split(";")) {
    const colon = declaration.indexOf(":");
    if (colon === -1) continue;
    const name = declaration.slice(0, colon).trim().toLowerCase();
    if (name !== property) continue;
    value = declaration.slice(colon + 1).trim().replace(/\s+/g, " ");
  }
  return value;
}

/** The declaration that actually wins for an element, by specificity and then source order. */
function winningDeclaration(css: string, chain: Element[], property: string): Winner | null {
  let winner: Winner | null = null;
  let winnerOrder = -1;
  for (const rule of rules(css)) {
    for (const selector of splitSelectorList(rule.selector)) {
      if (!selectorMatchesChain(selector, chain)) continue;
      const value = declarationValue(rule.body, property);
      if (value === null) continue;
      const ruleSpecificity = specificity(selector);
      const compare = winner ? compareSpecificity(ruleSpecificity, winner.specificity) : 1;
      if (winner === null || compare > 0 || (compare === 0 && rule.index >= winnerOrder)) {
        winner = { selector, value, specificity: ruleSpecificity };
        winnerOrder = rule.index;
      }
    }
  }
  return winner;
}

function scopesToTokenCard(selector: string): boolean {
  return tokenizeSelector(selector).compounds.some((compound) =>
    compound.classes.some((cls) => cls === "mcp-token" || cls === "mcp-tokens"),
  );
}

describe("assistant token card layout (#971)", () => {
  it("makes a token list item's single-column rule beat .scope-list li", () => {
    const css = fs.readFileSync(cssPath, "utf8");
    const base = specificity(".scope-list li");
    expect(base).toEqual([0, 1, 1]);

    const winner = winningDeclaration(css, TOKEN_ITEM_CHAIN, "grid-template-columns");
    expect(winner).not.toBeNull();
    expect(winner?.value).toBe("1fr");
    expect(compareSpecificity(winner!.specificity, base)).toBeGreaterThan(0);
  });

  it("keeps the audit row override unchanged at four columns", () => {
    const css = fs.readFileSync(cssPath, "utf8");
    const audit = rules(css).find((rule) =>
      splitSelectorList(rule.selector).includes(".mcp-audit .scope-list li"),
    );
    expect(audit).toBeDefined();
    expect(declarationValue(audit!.body, "grid-template-columns")).toBe(
      "max-content max-content max-content minmax(0, 1fr)",
    );
  });

  it("wraps long token-card paragraphs only inside the token card", () => {
    const css = fs.readFileSync(cssPath, "utf8");
    const winner = winningDeclaration(css, TOKEN_PARAGRAPH_CHAIN, "overflow-wrap");
    expect(winner).not.toBeNull();
    expect(winner?.value).toBe("anywhere");
    expect(scopesToTokenCard(winner!.selector)).toBe(true);
  });
});
