#!/bin/sh
set -eu
cd "$(dirname "$0")"
cargo build
dir=JobDesk.app/Contents
mkdir -p "$dir/MacOS"
cp target/debug/jobdesk "$dir/MacOS/JobDesk"
cat > "$dir/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>JobDesk</string>
<key>CFBundleIdentifier</key><string>local.jobdesk.app</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleName</key><string>JobDesk</string>
<key>CFBundleVersion</key><string>1</string>
<key>NSHighResolutionCapable</key><true/>
</dict></plist>
PLIST
codesign --force --sign - JobDesk.app
