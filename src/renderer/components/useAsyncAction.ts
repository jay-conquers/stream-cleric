import { useCallback, useState } from "react";

/**
 * The busy/error wrapper the views used to hand-copy around IPC work:
 * `run(task)` sets busy, clears the previous error, runs the task, and on
 * failure stores the error's message (or the fallback when the thrown value
 * carries none). Callers keep gating their buttons on `busy` as before.
 */
export function useAsyncAction(fallback: string): {
  busy: boolean;
  error: string;
  setError: (message: string) => void;
  run: (task: () => Promise<void>) => Promise<void>;
} {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const run = useCallback(
    async (task: () => Promise<void>): Promise<void> => {
      setBusy(true);
      setError("");
      try {
        await task();
      } catch (err) {
        setError(err instanceof Error ? err.message : fallback);
      } finally {
        setBusy(false);
      }
    },
    [fallback],
  );

  return { busy, error, setError, run };
}
