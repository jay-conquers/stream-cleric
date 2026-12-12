import { useEffect, useState } from "react";
import { api } from "../api";
import { POLL_GRAPH_LABELS, POLL_GRAPH_STYLES, parsePollGraphStyle, type PollGraphStyle } from "../../shared/poll-graph";

/**
 * Graph style for the live poll. Writes `polls.json` `graphStyle`, the same key the Polls page used.
 */
export function PollGraphStyleEditor({ initial }: { initial?: PollGraphStyle }) {
  const [style, setStyle] = useState<PollGraphStyle>(initial ?? "horizontal");
  const [ready, setReady] = useState(initial !== undefined);

  useEffect(() => {
    if (initial !== undefined) return;
    void api()?.pollsState().then((screen) => {
      setStyle(parsePollGraphStyle(screen.graphStyle));
      setReady(true);
    }).catch(() => undefined);
  }, [initial]);

  return (
    <PollGraphStyleControls
      style={style}
      disabled={!ready}
      onStyle={(next) => {
        setStyle(next);
        void api()?.pollsGraphStyle(next).then((screen) => {
          setStyle(parsePollGraphStyle(screen.graphStyle));
        }).catch(() => undefined);
      }}
    />
  );
}

export function PollGraphStyleControls({
  style,
  disabled,
  onStyle,
}: {
  style: PollGraphStyle;
  disabled?: boolean;
  onStyle: (style: PollGraphStyle) => void;
}) {
  return (
    <div className="poll-presets" role="group" aria-label="Graph style" data-testid="poll-graph-style">
      {POLL_GRAPH_STYLES.map((item) => (
        <button
          key={item}
          type="button"
          className={style === item ? "primary" : "ghost"}
          data-testid={`poll-style-${item}`}
          aria-pressed={style === item}
          disabled={disabled}
          onClick={() => onStyle(item)}
        >
          {POLL_GRAPH_LABELS[item]}
        </button>
      ))}
    </div>
  );
}
