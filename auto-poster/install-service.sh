#!/usr/bin/env bash
# Installs the auto-poster bridge as a per-user launchd service so it
# starts at login, restarts after crashes, and keeps schedules firing
# without leaving a terminal open.
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
LABEL="com.facebookgroupposter.helper"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
UID_NOW="$(id -u)"

if [ "${1:-}" = "--uninstall" ]; then
  launchctl bootout "gui/$UID_NOW/$LABEL" 2>/dev/null || true
  rm -f "$PLIST"
  echo "Removed $LABEL service."
  exit 0
fi

NODE="$(command -v node)"
if [ -z "$NODE" ]; then
  echo "node not found on PATH" >&2
  exit 1
fi

mkdir -p "$HOME/Library/LaunchAgents" "$DIR/results"
cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$NODE</string>
    <string>$DIR/src/main.js</string>
  </array>
  <key>WorkingDirectory</key>
  <string>$DIR</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>10</integer>
  <key>StandardOutPath</key>
  <string>$DIR/results/helper.log</string>
  <key>StandardErrorPath</key>
  <string>$DIR/results/helper.err.log</string>
  <key>ProcessType</key>
  <string>Interactive</string>
</dict>
</plist>
PLIST

launchctl bootout "gui/$UID_NOW/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$UID_NOW" "$PLIST"
launchctl kickstart -k "gui/$UID_NOW/$LABEL" || true
echo "Installed $LABEL (node: $NODE)"
echo "Logs: $DIR/results/helper.log"
sleep 1
curl -s http://127.0.0.1:17654/health || echo "(helper not answering yet — check the log above)"
echo
