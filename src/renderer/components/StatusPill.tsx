/** Header status chip. A joined channel stays in the pill when the sentence no longer names it. */
export function StatusPill({
  label,
  state,
  detail,
  viewers,
  channel: channelProp,
}: {
  label: string;
  state: string;
  detail: string;
  viewers?: number | null;
  /** The channel to keep visible. Omit to take `#name` from the status sentence. */
  channel?: string;
}) {
  const count =
    typeof viewers === "number" && state !== "offline" && state !== "idle" ? viewers.toLocaleString("en-US") : "";
  const watching = count ? `${count} watching` : "";
  const title = [detail, watching].filter(Boolean).join(" · ");
  const parsed = detail.match(/#[A-Za-z0-9_]{1,25}/)?.[0] ?? "";
  const channel = channelProp !== undefined ? channelProp : parsed;
  const repeatsChannel = Boolean(channel) && (detail.trim() === `Joined ${channel}` || detail.trim() === channel);
  const showDetail = Boolean(detail.trim()) && !repeatsChannel;
  return (
    <p className={`pill state-${state}`} title={title || label} aria-label={title || label}>
      <i aria-hidden="true" />
      <span className="pill-name" title={label}>
        {label}
      </span>
      {channel ? <span className="pill-channel">{channel}</span> : null}
      {detail ? (
        <em className={showDetail ? "pill-detail" : "pill-detail sr"} title={detail} aria-hidden="true">
          {detail}
        </em>
      ) : null}
      {count ? (
        <strong className="viewers">
          <span className="viewer-count">{count}</span>
          <span className="viewer-word"> watching</span>
        </strong>
      ) : null}
    </p>
  );
}
