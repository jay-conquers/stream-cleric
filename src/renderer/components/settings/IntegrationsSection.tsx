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
      <div className="settings-group" data-testid="settings-group-connections">
        <h4 className="settings-group-title">Connections</h4>
        <div data-testid="settings-block-overlay-key">
          <OverlayKeySettings />
        </div>
      </div>
      <div className="settings-group" data-testid="settings-group-assistants">
        <h4 className="settings-group-title">Assistant tools</h4>
        <div data-testid="settings-block-assistants">
          <McpSettings overlayPort={overlayPort} />
        </div>
      </div>
      <div className="settings-group" data-testid="settings-group-data">
        <h4 className="settings-group-title">Data</h4>
        <div data-testid="settings-block-import">
          <ImportPanel twitchOn={twitchOn} onLogin={onLogin} />
        </div>
      </div>
    </SettingsSection>
  );
}
