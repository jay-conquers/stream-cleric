import { donationWebhookUrls } from "../../../shared/kick/protocol";
import { useSettingsView } from "./settings-context";
import { SettingsSection } from "./fields";

/**
 * Donations used to sit inside Integrations. They have their own section now
 * so the support note and the Ko-fi / Fourthwall setup can be found without
 * scrolling past the connection tools. Nothing about the settings or the
 * relay behavior changed — this is the same block, moved.
 */
export function SupportSection() {
  const { settings } = useSettingsView();
  return (
    <SettingsSection id="support">
      <p className="form-note" data-testid="support-donations-copy">
        {"Stream Cleric is free and open source, and it always will be — donations are never required. If it's useful to you and you'd like to chip in, we're grateful for every donation. We also sell hosted plans and other tools at cantriplabs.com, if you'd rather get something for your money."}
      </p>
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
