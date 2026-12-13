type SinkElement = HTMLAudioElement & { setSinkId?: (sinkId: string) => Promise<void> };

/**
 * Point an audio element at an output device. A device that is gone falls
 * back to the default output; an element with no setSinkId just plays.
 */
export async function routeAudioElement(audio: HTMLAudioElement, deviceId: string): Promise<void> {
  const setSinkId = (audio as SinkElement).setSinkId;
  if (typeof setSinkId !== "function") return;
  try {
    await setSinkId.call(audio, deviceId);
  } catch {
    if (!deviceId) return;
    try {
      await setSinkId.call(audio, "");
    } catch {
      // Playback continues on the default output.
    }
  }
}
