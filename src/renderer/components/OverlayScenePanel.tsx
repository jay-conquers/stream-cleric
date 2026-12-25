import { useEffect, useState } from "react";
import type { ObsConnectionPublic } from "../../shared/obs-connection";
import type { LivePlatform } from "../../shared/live-snapshot";
import type { SceneMap } from "../../shared/overlay-layout";

/**
 * Scene map and layout list.
 * The OBS WebSocket form lives on Settings → Accounts & connections.
 */
export function OverlayScenePanel({
  url,
  layouts,
  activeId,
  primaryPlatform,
  scenes,
  obs,
  onShowLayout,
  onPrimary,
  onCopyLayout,
  onScenes,
  onOpenObsSettings,
}: {
  url: string;
  layouts: { id: string; name: string }[];
  activeId: string;
  primaryPlatform: LivePlatform;
  scenes: SceneMap;
  obs: ObsConnectionPublic | null;
  onShowLayout: (layoutId: string) => Promise<void>;
  onPrimary: (platform: LivePlatform) => Promise<void>;
  onCopyLayout: () => Promise<void>;
  onScenes: (patch: { defaultLayoutId?: string; transition?: "cut" | "fade"; fadeMs?: number; map?: SceneMap["map"] }) => Promise<void>;
  onOpenObsSettings?: () => void;
}) {
  const [fadeMs, setFadeMs] = useState(String(scenes.fadeMs));

  useEffect(() => {
    setFadeMs(String(scenes.fadeMs));
  }, [scenes.fadeMs]);

  const used = new Set(scenes.map.map((row) => row.sceneUuid));
  const available = (obs?.scenes ?? []).filter((scene) => !used.has(scene.sceneUuid));

  return (
    <>
      <section className="layout-scenes layout-scenes-connect" aria-label="Connect OBS">
        <h3>Connect OBS</h3>
        <p className="form-note" data-testid="overlay-obs-status">
          {obs?.connected ? "Connected to OBS." : "OBS is not connected. The overlay stays on the last layout."}
          {obs?.studioMode ? " Studio mode is on. The layout follows the program scene." : ""}
          {obs?.notice ? ` ${obs.notice}` : ""}
        </p>
        <button type="button" className="ghost" data-testid="open-obs-connection" onClick={() => onOpenObsSettings?.()}>
          Open OBS connection
        </button>
        <p className="form-note">
          Add one source at <code>{url}</code> for sound. A <code>?layout=</code> source is a picture of that layout and stays quiet while the main source is open.
        </p>
      </section>
      <section className="layout-scenes layout-scenes-controls" aria-label="Layouts and OBS scenes">
        <div className="layout-scenes-layout">
          <div className="file-row">
            <label>
              Layout
              <select aria-label="Layout" value={activeId} onChange={(event) => void onShowLayout(event.target.value)}>
                {layouts.map((layout) => (
                  <option key={layout.id} value={layout.id}>{layout.name}</option>
                ))}
              </select>
            </label>
            <button type="button" className="ghost" onClick={() => void onCopyLayout()}>Duplicate layout</button>
          </div>
          <div className="file-row">
            <label>
              Default layout
              <select
                aria-label="Default layout"
                value={scenes.defaultLayoutId}
                onChange={(event) => void onScenes({ defaultLayoutId: event.target.value })}
              >
                {layouts.map((layout) => (
                  <option key={layout.id} value={layout.id}>{layout.name}</option>
                ))}
              </select>
            </label>
            <label>
              Transition
              <select
                aria-label="Transition"
                value={scenes.transition}
                onChange={(event) => void onScenes({ transition: event.target.value === "fade" ? "fade" : "cut" })}
              >
                <option value="cut">Cut</option>
                <option value="fade">Fade</option>
              </select>
            </label>
            {scenes.transition === "fade" ? (
              <label>
                Fade milliseconds
                <input
                  type="number"
                  min={50}
                  max={500}
                  value={fadeMs}
                  onChange={(event) => setFadeMs(event.target.value)}
                  onBlur={() => {
                    const value = Number(fadeMs);
                    if (Number.isFinite(value)) void onScenes({ fadeMs: value });
                  }}
                />
              </label>
            ) : null}
          </div>
        </div>
        <div className="layout-scenes-platform">
          <label>
            Primary platform
            <select
              aria-label="Primary platform"
              value={primaryPlatform}
              onChange={(event) => {
                const value = event.target.value;
                const platform: LivePlatform = value === "youtube" || value === "kick" || value === "rumble" ? value : "twitch";
                void onPrimary(platform);
              }}
            >
              <option value="twitch">Twitch</option>
              <option value="youtube">YouTube</option>
              <option value="kick">Kick</option>
              <option value="rumble">Rumble</option>
            </select>
          </label>
          <p className="form-note">Used when two sites are live.</p>
          <p className="form-note">This layout shows until OBS changes scene.</p>
        </div>
        <div className="layout-scenes-map">
          {scenes.map.map((row) => (
            <div key={row.sceneUuid} className="file-row">
              <label>
                Scene
                <select
                  aria-label={`Scene ${row.sceneName || row.sceneUuid}`}
                  value={row.sceneUuid}
                  onChange={(event) => {
                    const scene = (obs?.scenes ?? []).find((item) => item.sceneUuid === event.target.value);
                    if (!scene) return;
                    void onScenes({
                      map: scenes.map.map((item) => item.sceneUuid === row.sceneUuid
                        ? { sceneUuid: scene.sceneUuid, sceneName: scene.sceneName, layoutId: item.layoutId }
                        : item),
                    });
                  }}
                >
                  <option value={row.sceneUuid}>{row.sceneName || row.sceneUuid}</option>
                  {(obs?.scenes ?? []).filter((scene) => scene.sceneUuid !== row.sceneUuid && !used.has(scene.sceneUuid)).map((scene) => (
                    <option key={scene.sceneUuid} value={scene.sceneUuid}>{scene.sceneName}</option>
                  ))}
                </select>
              </label>
              <label>
                Shows
                <select
                  aria-label={`Layout for ${row.sceneName || "scene"}`}
                  value={row.layoutId}
                  onChange={(event) => void onScenes({
                    map: scenes.map.map((item) => item.sceneUuid === row.sceneUuid ? { ...item, layoutId: event.target.value } : item),
                  })}
                >
                  {layouts.map((layout) => (
                    <option key={layout.id} value={layout.id}>{layout.name}</option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                className="ghost"
                onClick={() => void onScenes({ map: scenes.map.filter((item) => item.sceneUuid !== row.sceneUuid) })}
              >
                Remove
              </button>
            </div>
          ))}
          <SceneAdd
            scenes={available}
            onAdd={(scene) => void onScenes({
              map: [...scenes.map, { sceneUuid: scene.sceneUuid, sceneName: scene.sceneName, layoutId: scenes.defaultLayoutId || activeId }],
            })}
          />
        </div>
      </section>
    </>
  );
}

function SceneAdd({
  scenes,
  onAdd,
}: {
  scenes: { sceneUuid: string; sceneName: string }[];
  onAdd: (scene: { sceneUuid: string; sceneName: string }) => void;
}) {
  const [sceneUuid, setSceneUuid] = useState(scenes[0]?.sceneUuid ?? "");
  useEffect(() => {
    if (!scenes.some((scene) => scene.sceneUuid === sceneUuid)) setSceneUuid(scenes[0]?.sceneUuid ?? "");
  }, [scenes, sceneUuid]);
  return (
    <div className="file-row">
      <label>
        Add scene
        <select aria-label="Add scene" value={sceneUuid} onChange={(event) => setSceneUuid(event.target.value)} disabled={scenes.length === 0}>
          {scenes.length === 0 ? <option value="">No scenes fetched</option> : null}
          {scenes.map((scene) => (
            <option key={scene.sceneUuid} value={scene.sceneUuid}>{scene.sceneName}</option>
          ))}
        </select>
      </label>
      <button
        type="button"
        disabled={!sceneUuid}
        onClick={() => {
          const scene = scenes.find((item) => item.sceneUuid === sceneUuid);
          if (scene) onAdd(scene);
        }}
      >
        Add scene
      </button>
    </div>
  );
}
