import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { api } from "./api";
import { McpConfirmDialog } from "./components/McpConfirmDialog";
import "./styles.css";

function ConfirmApp() {
  const [sentence, setSentence] = useState("");

  useEffect(() => {
    const bridge = api();
    if (!bridge) return;
    let gone = false;
    void bridge.mcpConfirmRead().then((next) => {
      if (!gone) setSentence(next);
    }).catch(() => undefined);
    return () => {
      gone = true;
    };
  }, []);

  if (!sentence) return null;
  return (
    <McpConfirmDialog
      sentence={sentence}
      onAnswer={(answer) => {
        void api()?.mcpConfirmAnswer(answer);
      }}
    />
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(
  <StrictMode>
    <ConfirmApp />
  </StrictMode>,
);
