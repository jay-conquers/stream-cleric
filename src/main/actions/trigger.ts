/**
 * The saved rule a live trigger runs.
 * The copy turns Allow test on so a chat step walks the same path as Test.
 * The caller's body is not a rule, and the saved object is not modified.
 */
export function ruleForTrigger<T extends { id: string; allowTest: boolean }>(rules: readonly T[], ruleId: string): T | null {
  const id = ruleId.trim();
  if (!id || id.length > 80 || /[\s/\\]/.test(id) || id.includes("..") || id.includes("://")) return null;
  const rule = rules.find((item) => item.id === id);
  if (!rule) return null;
  return { ...rule, allowTest: true };
}
