#!/usr/bin/env bash
# Linux only. Install the AppImage into the current user's launcher (wofi, rofi, walker, the KDE/GNOME menus).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APPIMAGE="$(find "$ROOT/release" -maxdepth 1 -name 'StreamCleric-*.AppImage' -printf '%T@ %p\n' | sort -nr | head -1 | cut -d' ' -f2-)"
if [[ -z "${APPIMAGE}" || ! -f "${APPIMAGE}" ]]; then
  echo "No AppImage in release/. Run ./scripts/build-appimage.sh first." >&2
  exit 1
fi

mkdir -p "$HOME/Applications" \
  "$HOME/.local/share/applications" \
  "$HOME/.local/share/icons/hicolor/256x256/apps"
install -m 0755 "$APPIMAGE" "$HOME/Applications/StreamCleric.AppImage"
install -m 0644 "$ROOT/build/icons/256x256.png" "$HOME/.local/share/icons/hicolor/256x256/apps/stream-cleric.png"

cat > "$HOME/.local/share/applications/stream-cleric.desktop" <<EOF
[Desktop Entry]
Version=1.0
Type=Application
Name=Stream Cleric
GenericName=Stream desk
Comment=Twitch, YouTube, and Kick chat and stream info
Exec=$HOME/Applications/StreamCleric.AppImage --ozone-platform-hint=auto %U
Icon=$HOME/.local/share/icons/hicolor/256x256/apps/stream-cleric.png
Terminal=false
Categories=AudioVideo;Network;
StartupWMClass=stream-cleric
Keywords=twitch;youtube;kick;chat;stream;
StartupNotify=true
EOF

chmod 0644 "$HOME/.local/share/applications/stream-cleric.desktop"
update-desktop-database "$HOME/.local/share/applications" 2>/dev/null || true

echo "Installed:"
echo "  $HOME/Applications/StreamCleric.AppImage"
echo "  $HOME/.local/share/applications/stream-cleric.desktop"
echo "Stream Cleric should show up in the Hyprland launcher. If it does not, restart the launcher."
echo "If the AppImage refuses to start, install fuse2 or run:"
echo "  APPIMAGE_EXTRACT_AND_RUN=1 $HOME/Applications/StreamCleric.AppImage"
