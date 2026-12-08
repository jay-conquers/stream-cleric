/**
 * Allow or Deny one MCP call. The sentence names the assistant, the tool, and the target.
 */
export function McpConfirmDialog({
  sentence,
  onAnswer,
}: {
  sentence: string;
  onAnswer: (answer: "allow" | "deny") => void;
}) {
  return (
    <main className="mcp-confirm">
      <p data-testid="mcp-confirm-sentence">{sentence}</p>
      <div className="mcp-confirm-actions">
        <button type="button" className="ghost" data-testid="mcp-confirm-deny" onClick={() => onAnswer("deny")}>
          Deny
        </button>
        <button type="button" className="primary" data-testid="mcp-confirm-allow" onClick={() => onAnswer("allow")}>
          Allow
        </button>
      </div>
    </main>
  );
}
