import { registerActionIpc } from "./action-rules";
import { registerEventAlertIpc } from "./event-alerts";
import { registerAccountIpc } from "./accounts";
import { registerAskIpc } from "./ask";
import { registerBotIpc } from "./bot";
import { registerChatIpc } from "./chat";
import { registerDeskIpc } from "./desk";
import { registerDiagnosticsIpc } from "./diagnostics";
import { registerMcpIpc } from "./mcp";
import { registerOverlayIpc } from "./overlay";
import { registerPollIpc } from "./polls";
import { registerRedeemIpc } from "./redeems";
import { registerSoundIpc } from "./sounds";
import { registerCharacterVoiceIpc } from "./character-voice";
import { registerSpeechIpc } from "./speech";
import { registerStreamIpc } from "./stream";
import { registerHighlightsIpc } from "./highlights";
import { registerCantripIpc } from "./cantrip";
import type { WindowIpc } from "./types";

/** Registers every window-to-app channel. Electron looks each one up by name. */
export function registerWindowIpc(deps: WindowIpc): void {
  registerDeskIpc(deps);
  registerDiagnosticsIpc(deps);
  registerAccountIpc(deps);
  registerChatIpc(deps);
  registerStreamIpc(deps);
  registerActionIpc(deps);
  registerEventAlertIpc(deps);
  registerRedeemIpc(deps);
  registerSoundIpc(deps);
  registerOverlayIpc(deps);
  registerSpeechIpc(deps);
  registerCharacterVoiceIpc(deps);
  registerBotIpc(deps);
  registerMcpIpc(deps);
  registerAskIpc(deps);
  registerPollIpc(deps);
  registerHighlightsIpc(deps);
  registerCantripIpc(deps);
}
