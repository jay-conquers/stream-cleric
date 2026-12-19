/** Empty string means the system default output. */
export const SYSTEM_OUTPUT_DEVICE = "";

export interface OutputDeviceChoice {
  deviceId: string;
  label: string;
  /** True when the platform did not provide a device name. */
  unlabeled: boolean;
}

export interface OutputDeviceList {
  /**
   * False when outputs could not be listed.
   * A saved id is kept so playback can still try that device.
   */
  ok: boolean;
  choices: OutputDeviceChoice[];
  labelsHidden: boolean;
  /** The platform's own default output name, when it reports one. Empty otherwise. */
  defaultLabel: string;
}

/** Chromium pseudo-devices. System default already covers them. */
const PSEUDO_OUTPUTS = new Set(["default", "communications"]);

export function sanitizeOutputDeviceId(value: string): string {
  const text = value.trim();
  if (!text || text.length > 256) return SYSTEM_OUTPUT_DEVICE;
  if (/[\u0000-\u001f\u007f]/.test(text)) return SYSTEM_OUTPUT_DEVICE;
  return text;
}

export function outputDeviceChoices(
  devices: readonly { kind?: string; deviceId?: string; label?: string }[],
): OutputDeviceChoice[] {
  const seen = new Set<string>();
  const choices: OutputDeviceChoice[] = [];
  let hidden = 0;
  for (const device of devices) {
    if (device.kind !== "audiooutput") continue;
    const deviceId = sanitizeOutputDeviceId(device.deviceId ?? "");
    if (!deviceId || PSEUDO_OUTPUTS.has(deviceId) || seen.has(deviceId)) continue;
    seen.add(deviceId);
    const label = (device.label ?? "").trim();
    const unlabeled = label.length === 0;
    if (unlabeled) hidden += 1;
    choices.push({
      deviceId,
      label: unlabeled ? `Audio output ${hidden}` : label,
      unlabeled,
    });
  }
  return choices;
}

/** `null` means the device list could not be read. */
export function outputDeviceList(
  devices: readonly { kind?: string; deviceId?: string; label?: string }[] | null,
): OutputDeviceList {
  if (!devices) return { ok: false, choices: [], labelsHidden: false, defaultLabel: "" };
  const choices = outputDeviceChoices(devices);
  const defaultDevice = devices.find(
    (device) => device.kind === "audiooutput" && (device.deviceId === "default" || device.deviceId === "communications"),
  );
  return {
    ok: true,
    choices,
    labelsHidden: choices.length > 0 && choices.every((choice) => choice.unlabeled),
    defaultLabel: (defaultDevice?.label ?? "").trim(),
  };
}

/**
 * The id to open. An unplugged device falls back to the system default once
 * the list has been read. A failed listing keeps the saved id so a later
 * attempt can still reach it.
 */
export function resolveOutputDeviceId(savedId: string, list: OutputDeviceList): string {
  const id = sanitizeOutputDeviceId(savedId);
  if (!id) return SYSTEM_OUTPUT_DEVICE;
  if (!list.ok) return id;
  return list.choices.some((choice) => choice.deviceId === id) ? id : SYSTEM_OUTPUT_DEVICE;
}

/**
 * Conservative name heuristic for a capture/loopback sink a streamer may not
 * hear in the room. Ordinary speaker and headphone names never match, and an
 * unknown name is never guessed at.
 */
const CAPTURE_OUTPUT_PATTERNS: readonly RegExp[] = [
  /\bloopback\b/i,
  /\bvirtual\b/i,
  /\bobs\b/i,
  /\bdesktop[- ]?stream\b/i,
  /\bblackhole\b/i,
  /\bsoundflower\b/i,
  /\bvoicemeeter\b/i,
  /\bvb[- ]?audio\b/i,
  /\bcable (?:output|input)\b/i,
  /\bmonitor of\b/i,
  /\bstereo mix\b/i,
  /\baggregate device\b/i,
  /\bwave link\b/i,
  /\bndi\b/i,
  /\bdante\b/i,
];

export function likelyCaptureOutput(label: string): boolean {
  const text = label.trim();
  if (!text) return false;
  return CAPTURE_OUTPUT_PATTERNS.some((pattern) => pattern.test(text));
}

export interface SpeechRoutingView {
  /** The device the Speech page will actually use, worded for display. */
  effectiveLabel: string;
  /** The platform's resolved default name. Empty when it does not provide one. */
  resolvedDefaultName: string;
  /** True when the streamer picked a local device instead of the system default. */
  selected: boolean;
  /** A conservative guess that this output is a capture/loopback sink. */
  virtual: boolean;
  /** A local device is an extra copy on top of the overlay's own playback. */
  doublePlay: boolean;
}

/**
 * Display-only view of Speech's output route. This changes nothing about
 * playback: it names the effective device and the two traps the Speech page
 * needs to explain — a local device doubling the overlay, and a default sink
 * that may be a capture device the streamer cannot hear.
 */
export function speechRoutingView(savedId: string, list: OutputDeviceList | null): SpeechRoutingView {
  const id = list ? resolveOutputDeviceId(savedId, list) : sanitizeOutputDeviceId(savedId);
  if (id) {
    const choice = list?.ok ? list.choices.find((item) => item.deviceId === id) : undefined;
    const label = choice?.label ?? "Selected device";
    return {
      effectiveLabel: label,
      resolvedDefaultName: "",
      selected: true,
      virtual: likelyCaptureOutput(label),
      doublePlay: true,
    };
  }
  const resolved = list?.ok ? list.defaultLabel : "";
  return {
    effectiveLabel: resolved ? `System default (${resolved})` : "System default",
    resolvedDefaultName: resolved,
    selected: false,
    virtual: likelyCaptureOutput(resolved),
    doublePlay: false,
  };
}

export const SPEECH_DOUBLE_PLAY_NOTE =
  "Lines also play through the overlay browser source, so a device selected here plays them twice on stream.";
export const SPEECH_VIRTUAL_SINK_NOTE =
  "This output looks like a virtual or capture device. If you cannot hear Speech in the room, choose another output.";
export const SPEECH_OVERLAY_ROUTE_NOTE =
  "Speech always plays through the overlay browser source (the overlay strip). A local output device is an extra copy for this computer.";

export type SinkRoute = "audio-context" | "audio-element" | "default";

/**
 * The chime is generated in Web Audio, so the context sink is the one that
 * keeps that graph on the chosen device. The media element is the fallback
 * when the context cannot select a device.
 */
export function chooseSinkRoute(available: { audioContext: boolean; audioElement: boolean }): SinkRoute {
  if (available.audioContext) return "audio-context";
  if (available.audioElement) return "audio-element";
  return "default";
}
