import { TABS_SUMMARY } from "../../../shared/desk-tabs";
import { TabPicker } from "../DeskTabs";
import { UpdateSettings } from "../UpdateSettings";
import { useSettingsView } from "./settings-context";
import { SettingsSection } from "./fields";

export function AppSection() {
  const vm = useSettingsView();
  const { changeTab, chooseAppearance, onOpenRelease, onUpdateAction, settings, updateScreen, version } = vm;
  return (
    <SettingsSection id="app">
              <fieldset className="appearance-picker">
                <legend>Appearance</legend>
                {(
                  [
                    ["dark", "Dark"],
                    ["light", "Light"],
                    ["system", "Match system"],
                  ] as const
                ).map(([value, label]) => (
                  <label key={value} className="check-row">
                    <input
                      type="radio"
                      name="appearance"
                      value={value}
                      data-setting="appearance"
                      checked={(settings.appearance ?? "dark") === value}
                      onChange={() => {
                        void chooseAppearance(value);
                      }}
                    />
                    <span>{label}</span>
                  </label>
                ))}
              </fieldset>
              <h4>Updates</h4>
              <UpdateSettings version={version} screen={updateScreen} onAction={onUpdateAction} onOpenRelease={onOpenRelease} />
              <div data-testid="settings-block-tabs">
                <h4>Panels</h4>
                <p className="count">{TABS_SUMMARY}</p>
                <div data-setting="tabs">
                  <TabPicker tabs={settings.tabs} platforms={settings.platforms} onToggle={(id, shown) => void changeTab(id, shown)} />
                </div>
              </div>
    </SettingsSection>
  );
}
