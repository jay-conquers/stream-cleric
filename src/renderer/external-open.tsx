import { useState } from "react";
import { api } from "./api";

/**
 * Open a URL through the host. The desktop shell needs a default browser to be
 * configured; when that is missing the call rejects, and the caller shows the
 * address to copy instead of letting the click die in an OS dialog.
 */
export async function openExternalOrFallback(open: (url: string) => Promise<void>, url: string): Promise<string | null> {
  try {
    await open(url);
    return null;
  } catch {
    return url;
  }
}

/** The copyable address shown when a connect flow cannot open a browser. */
export function OpenExternalFallback({ url }: { url: string | null }) {
  if (!url) return null;
  return (
    <p className="form-error" data-testid="open-external-fallback" role="status">
      A browser could not be opened. Copy this address into one: <code>{url}</code>
    </p>
  );
}

/** Shared state for one connect card: the last address the host refused to open. */
export function useExternalOpen(): { failedUrl: string | null; open: (url: string) => void } {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  return {
    failedUrl,
    open: (url: string) => {
      void (async () => {
        const bridge = api();
        if (!bridge) {
          setFailedUrl(url);
          return;
        }
        setFailedUrl(await openExternalOrFallback((target) => bridge.openExternal(target), url));
      })();
    },
  };
}
