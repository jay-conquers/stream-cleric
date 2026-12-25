import { donationWebhookUrls } from "../../../shared/kick/protocol";
import { ImportPanel } from "../ImportPanel";
import { McpSettings } from "../McpSettings";
import { OverlayKeySettings } from "./OverlayKeySettings";
import { useSettingsView } from "./settings-context";
import { SettingsSection } from "./fields";

export function IntegrationsSection() {
  const vm = useSettingsView();
  const { onLogin, settings, status, twitchOn } = vm;
  const overlayPort = status.overlay.listening ? status.overlay.port : settings.overlayPort;
  return (
    <SettingsSection id="integrations">
              <div data-testid="settings-block-overlay-key">
                <OverlayKeySettings />
              </div>
              <div data-testid="settings-block-assistants">
                <h4>Assistants</h4>
                <McpSettings overlayPort={overlayPort} />
              </div>
              <div data-testid="settings-block-import">
                <ImportPanel twitchOn={twitchOn} onLogin={onLogin} />
              </div>
              <div data-testid="settings-block-tips">
                <TipsSetup relayUrl={settings.kickRelayUrl} />
              </div>
    </SettingsSection>
  );
}

function TipsSetup({ relayUrl }: { relayUrl: string }) {
  const urls = donationWebhookUrls(relayUrl);
  return (
    <>
      <h4>Donations</h4>
      <p className="count">Ko-fi and Fourthwall can trigger actions. Their secrets stay on the relay.</p>
      <details className="more-disclosure">
        <summary>Ko-fi</summary>
        <p>1. Put Ko-fi’s token on the relay, not here. The relay setting is KOFI_VERIFICATION_TOKEN.</p>
        <p>2. In Ko-fi, set the webhook URL to {urls.kofi || "https://<your relay host>/webhooks/kofi"}.</p>
        <p>3. Donations are kept. A first subscription payment is kept. Shop orders and commissions are ignored.</p>
      </details>
      <details className="more-disclosure">
        <summary>Fourthwall</summary>
        <p>1. Put the shop secret on the relay, not here. The relay setting is FOURTHWALL_WEBHOOK_SECRET.</p>
        <p>2. In Fourthwall, add a donation webhook to {urls.fourthwall || "https://<your relay host>/webhooks/fourthwall"}.</p>
        <p>3. Only a completed donation is kept. The email is not kept.</p>
      </details>
      <p className="count">Repeats within two days are ignored.</p>
    </>
  );
}

