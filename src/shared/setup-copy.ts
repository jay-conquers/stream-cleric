/**
 * Twitch chat is read without a login once a channel is set.
 * With no channel, and nobody signed in, nothing is being read.
 * A signed-in login is used as the channel when the field is empty.
 */

/** Chat banner shown before a Twitch client ID is saved. That state is logged out. */
export function chatSetupBanner(channel: string): string {
  if (!channel.trim()) {
    return "Set a Twitch channel in Settings to read chat. Finish Twitch setup to edit the title and send chat.";
  }
  return "Finish Twitch setup to edit the title and send chat. Reading chat already works.";
}

/** Channel page while logged out. Login is only required to edit the title. */
export function channelTitleLock(channel: string): string {
  if (!channel.trim()) return "Set a Twitch channel in Settings to read chat. Log in to edit the title.";
  return "Log in to edit the title. Reading chat already works.";
}
