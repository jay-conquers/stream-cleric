import { api } from "../../api";
import { UpdateSettings } from "../UpdateSettings";
import { useAsyncAction } from "../useAsyncAction";
import { useSettingsView } from "./settings-context";
import { SettingsSection } from "./fields";

export function AppSection() {
  const vm = useSettingsView();
  const { chooseAppearance, onOpenRelease, onUpdateAction, settings, updateScreen, version } = vm;
  const support = useAsyncAction("Could not export diagnostics.");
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
              <h4>Support</h4>
              <button
                type="button"
                className="ghost"
                data-testid="settings-diagnostics-export"
                disabled={support.busy}
                onClick={() => {
                  void support.run(async () => {
                    const bridge = api();
                    if (!bridge) return;
                    await bridge.diagnosticsExport();
                  });
                }}
              >
                Export diagnostics
              </button>
              {support.error ? <p className="form-error" role="alert">{support.error}</p> : null}
    </SettingsSection>
  );
}
