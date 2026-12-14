#!/bin/sh
set -eu
cd "$(dirname "$0")"
version=$(sed -n 's/^version *= *"\([^"]*\)".*/\1/p' Cargo.toml | head -1)
test -n "$version"
case "${1:-}" in
  --universal)
    app="target/universal/Offer Deck.app"
    : "${MACOSX_DEPLOYMENT_TARGET:=13.0}"
    ;;
  "")
    cargo build --locked
    app="Offer Deck.app"
    ;;
  *) echo "Usage: sh package-mac.sh [--universal]" >&2; exit 2 ;;
esac
dir="$app/Contents"
binary="$dir/MacOS/Offer Deck"
mkdir -p "$dir/MacOS" "$dir/Resources"
if [ "${1:-}" = --universal ]; then
  lipo -create target/slices/aarch64-apple-darwin/offer-deck \
    target/slices/x86_64-apple-darwin/offer-deck -output "$binary"
  chmod 755 "$binary"
  case "$(lipo -archs "$binary")" in
    "arm64 x86_64"|"x86_64 arm64") ;;
    *) echo "Expected both Apple Silicon and Intel slices" >&2; exit 1 ;;
  esac
else
  cp target/debug/offer-deck "$binary"
fi
cp icons/icon.icns "$dir/Resources/icon.icns"
cat > "$dir/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>Offer Deck</string>
<key>CFBundleIdentifier</key><string>local.jobdesk.app</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleName</key><string>Offer Deck</string>
<key>CFBundleDisplayName</key><string>Offer Deck</string>
<key>CFBundleIconFile</key><string>icon.icns</string>
<key>CFBundleVersion</key><string>${GITHUB_RUN_NUMBER:-1}</string>
<key>CFBundleShortVersionString</key><string>$version</string>
<key>NSHighResolutionCapable</key><true/>
</dict></plist>
PLIST
if [ "${1:-}" = --universal ]; then
  plutil -insert LSMinimumSystemVersion -string "$MACOSX_DEPLOYMENT_TARGET" "$dir/Info.plist"
fi
plutil -lint "$dir/Info.plist"
codesign --force --sign - "$app"
codesign --verify --strict --verbose=2 "$app"
if [ "${1:-}" = --universal ]; then
  mkdir -p target/downloads
  ln -sfn /Applications target/universal/Applications
  hdiutil create -ov -volname "Offer Deck" -srcfolder target/universal \
    -fs HFS+ -format UDZO target/downloads/Offer-Deck-macOS.dmg
  hdiutil verify target/downloads/Offer-Deck-macOS.dmg
  git archive --format=zip -o target/downloads/Offer-Deck-Chrome.zip HEAD:extension
  cd target/downloads
  unzip -t Offer-Deck-Chrome.zip
  shasum -a 256 Offer-Deck-macOS.dmg Offer-Deck-Chrome.zip > SHA256SUMS.txt
  shasum -a 256 -c SHA256SUMS.txt
fi
