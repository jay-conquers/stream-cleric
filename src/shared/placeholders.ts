/**
 * The one {placeholder} template scanner. A known name is replaced with its
 * value; unknown braces stay as written, and inserted values are never
 * rescanned. When maxCodePoints is set, scanning stops once the output
 * reaches it and the result is cut to it.
 */
export function expandPlaceholders(
  template: string,
  known: readonly string[],
  values: Readonly<Record<string, string>>,
  maxCodePoints?: number,
): string {
  let out = "";
  for (let i = 0; i < template.length && (maxCodePoints === undefined || [...out].length < maxCodePoints); ) {
    if (template[i] !== "{") {
      out += template[i];
      i += 1;
      continue;
    }
    const end = template.indexOf("}", i + 1);
    if (end === -1) {
      out += template[i];
      i += 1;
      continue;
    }
    const name = template.slice(i + 1, end);
    if (known.includes(name)) {
      out += values[name] ?? "";
      i = end + 1;
      continue;
    }
    out += template.slice(i, end + 1);
    i = end + 1;
  }
  return maxCodePoints === undefined ? out : [...out].slice(0, maxCodePoints).join("");
}
