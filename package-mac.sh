#!/bin/sh
set -eu
cd "$(dirname "$0")"
cargo build
dir="Offer Deck.app/Contents"
mkdir -p "$dir/MacOS" "$dir/Resources"
cp target/debug/offer-deck "$dir/MacOS/Offer Deck"
cp icons/icon.icns "$dir/Resources/icon.icns"
cat > "$dir/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>Offer Deck</string>
<key>CFBundleIdentifier</key><string>local.jobdesk.app</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleName</key><string>Offer Deck</string>
<key>CFBundleDisplayName</key><string>Offer Deck</string>
<key>CFBundleIconFile</key><string>icon.icns</string>
<key>CFBundleVersion</key><string>1</string>
<key>NSHighResolutionCapable</key><true/>
</dict></plist>
PLIST
codesign --force --sign - "Offer Deck.app"
