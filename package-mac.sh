#!/bin/sh
set -eu
cd "$(dirname "$0")"
version=$(sed -n 's/^version *= *"\([^"]*\)".*/\1/p' Cargo.toml | head -1)
test -n "$version"
case "${1:-}" in
  --universal)
    app="target/universal/Applyst.app"
    : "${MACOSX_DEPLOYMENT_TARGET:=13.0}"
    ;;
  --release)
    cargo build --release --locked --features tauri/custom-protocol
    app="Applyst.app"
    profile=release
    ;;
  "")
    cargo build --locked
    app="Applyst.app"
    profile=debug
    ;;
  *) echo "Usage: sh package-mac.sh [--release|--universal]" >&2; exit 2 ;;
esac
dir="$app/Contents"
binary="$dir/MacOS/Applyst"
mkdir -p "$dir/MacOS" "$dir/Resources"
if [ "${1:-}" = --universal ]; then
  lipo -create target/slices/aarch64-apple-darwin/applyst \
    target/slices/x86_64-apple-darwin/applyst -output "$binary"
  chmod 755 "$binary"
  case "$(lipo -archs "$binary")" in
    "arm64 x86_64"|"x86_64 arm64") ;;
    *) echo "Expected both Apple Silicon and Intel slices" >&2; exit 1 ;;
  esac
else
  # Never truncate the executable mapped by a running instance.
  cp "target/$profile/applyst" "$binary.new.$$"
  mv -f "$binary.new.$$" "$binary"
fi
cp icons/icon.icns "$dir/Resources/icon.icns"
cat > "$dir/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>Applyst</string>
<key>CFBundleIdentifier</key><string>local.jobdesk.app</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleName</key><string>Applyst</string>
<key>CFBundleDisplayName</key><string>Applyst</string>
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
  hdiutil create -ov -volname "Applyst" -srcfolder target/universal \
    -fs HFS+ -format UDZO target/downloads/Applyst-macOS.dmg
  hdiutil verify target/downloads/Applyst-macOS.dmg
  git archive --format=zip -o target/downloads/Applyst-Chrome.zip HEAD:extension
  cd target/downloads
  unzip -t Applyst-Chrome.zip
  shasum -a 256 Applyst-macOS.dmg Applyst-Chrome.zip > SHA256SUMS.txt
  shasum -a 256 -c SHA256SUMS.txt
fi
