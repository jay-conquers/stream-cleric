import type { ResolvedWidget } from "../../shared/overlay-layout";
import type { InstalledPackageSummary, PackageField } from "../../shared/widget-package";

/** Settings for an installed package. The package runs in the overlay sandbox. */
export function OverlayPackageSettings({
  widget,
  packages,
  onSettings,
  onPickMedia,
  onButton,
  logs = [],
}: {
  widget: ResolvedWidget;
  packages: readonly InstalledPackageSummary[];
  onSettings: (patch: Record<string, unknown>) => Promise<void>;
  onPickMedia: (kind: "image" | "video" | "sound") => Promise<string | null>;
  onButton?: (fieldId: string) => void;
  logs?: readonly { level: string; message: string }[];
}) {
  if (!widget.packageId) return null;
  const installed = packages.filter((item) => item.id === widget.packageId);
  const version = typeof widget.settings.packageVersion === "string" ? widget.settings.packageVersion : "";
  const summary = installed.find((item) => item.version === version) ?? installed[0];
  if (!summary) return <p className="form-note">Package not installed.</p>;
  const groups = fieldGroups(summary.fields);
  return (
    <div className="package-settings" data-testid="package-settings">
      <p className="form-note" data-testid="package-inert">This package runs in a sandbox. It cannot reach the network.</p>
      <p className="form-note" data-testid="package-credit">
        {summary.name}. {summary.author || "No author"}. {summary.license || "No license declared"}. {summary.attribution || "No attribution"}
      </p>
      {installed.length > 1 ? (
        <label className="package-version">
          Version
          <select
            data-testid="package-version"
            value={summary.version}
            onChange={(event) => void onSettings({ packageVersion: event.target.value })}
          >
            {installed.map((item) => <option key={item.version} value={item.version}>{item.version}</option>)}
          </select>
        </label>
      ) : (
        <p className="form-note">Version {summary.version}</p>
      )}
      <div className="package-groups">
        {groups.map((group) => {
          const controls = group.fields.filter((field) => field.type !== "button");
          const actions = group.fields.filter((field) => field.type === "button");
          return (
            <section key={group.name || "fields"} className="package-group" data-testid="package-group">
              {group.name ? <h3 className="package-group-title">{group.name}</h3> : null}
              {controls.length > 0 ? (
                <div className="package-fields">
                  {controls.map((field) => (
                    <PackageFieldControl
                      key={field.id}
                      field={field}
                      value={widget.settings[field.id]}
                      onSettings={onSettings}
                      onPickMedia={onPickMedia}
                      onButton={onButton}
                    />
                  ))}
                </div>
              ) : null}
              {actions.length > 0 ? (
                <div className="package-actions">
                  {actions.map((field) => (
                    <PackageFieldControl
                      key={field.id}
                      field={field}
                      value={widget.settings[field.id]}
                      onSettings={onSettings}
                      onPickMedia={onPickMedia}
                      onButton={onButton}
                    />
                  ))}
                </div>
              ) : null}
            </section>
          );
        })}
      </div>
      {logs.length > 0 ? (
        <ul data-testid="package-log">
          {logs.map((line, index) => <li key={`${line.level}-${index}`}>{line.level}: {line.message}</li>)}
        </ul>
      ) : null}
    </div>
  );
}

function PackageFieldControl({
  field,
  value,
  onSettings,
  onPickMedia,
  onButton,
}: {
  field: PackageField;
  value: unknown;
  onSettings: (patch: Record<string, unknown>) => Promise<void>;
  onPickMedia: (kind: "image" | "video" | "sound") => Promise<string | null>;
  onButton?: (fieldId: string) => void;
}) {
  if (field.type === "button") {
    return (
      <button type="button" className="ghost" data-testid={`package-button-${field.id}`} disabled={!onButton} onClick={() => onButton?.(field.id)}>
        {field.label}
      </button>
    );
  }
  if (field.type === "checkbox") {
    return (
      <label className="check-row">
        <input type="checkbox" checked={value === true} onChange={(event) => void onSettings({ [field.id]: event.target.checked })} />
        {field.label}
      </label>
    );
  }
  if (field.type === "dropdown") {
    return (
      <label>
        {field.label}
        <select value={typeof value === "string" ? value : ""} onChange={(event) => void onSettings({ [field.id]: event.target.value })}>
          {(field.options ?? []).map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
        </select>
      </label>
    );
  }
  if (field.type === "textarea") {
    return (
      <label>
        {field.label}
        <textarea
          maxLength={field.maxLength ?? 2000}
          value={typeof value === "string" ? value : ""}
          onChange={(event) => void onSettings({ [field.id]: event.target.value })}
        />
      </label>
    );
  }
  if (field.type === "image" || field.type === "sound" || field.type === "video") {
    const kind = field.type === "image" ? "image" : field.type === "video" ? "video" : "sound";
    return (
      <label>
        {field.label}
        <button type="button" className="ghost" onClick={() => void pick(kind, field.id, onPickMedia, onSettings)}>
          {typeof value === "string" && value ? "Replace file" : "Choose file"}
        </button>
      </label>
    );
  }
  const numeric = field.type === "number" || field.type === "slider";
  return (
    <label>
      {field.label}
      <input
        type={field.type === "color" ? "color" : numeric ? "number" : "text"}
        min={numeric ? field.min : undefined}
        max={numeric ? field.max : undefined}
        step={numeric ? field.step : undefined}
        maxLength={field.maxLength}
        value={typeof value === "string" || typeof value === "number" ? value : ""}
        onChange={(event) => void onSettings({ [field.id]: numeric ? Number(event.target.value) : event.target.value })}
      />
    </label>
  );
}

async function pick(
  kind: "image" | "video" | "sound",
  id: string,
  onPickMedia: (kind: "image" | "video" | "sound") => Promise<string | null>,
  onSettings: (patch: Record<string, unknown>) => Promise<void>,
): Promise<void> {
  const mediaId = await onPickMedia(kind);
  if (mediaId) await onSettings({ [id]: mediaId });
}

function fieldGroups(fields: readonly PackageField[]): { name: string; fields: PackageField[] }[] {
  const groups: { name: string; fields: PackageField[] }[] = [];
  for (const field of fields) {
    const name = field.group;
    const current = groups.find((group) => group.name === name);
    if (current) current.fields.push(field);
    else groups.push({ name, fields: [field] });
  }
  return groups;
}
