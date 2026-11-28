#!/bin/bash
# Build DeskPet 0.1.9 for Apple silicon: ad-hoc signed .app inside a UDZO DMG,
# plus the DSH plugin package (directory zip + npm tarball).
#
# This script only writes under <repo>/build and <repo>/dist. It never touches
# dist/archive, /Applications/DeskPet.app, or ~/.deskpet.
set -euo pipefail

VERSION="0.1.9"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
REPORT="${DESKPET_RELEASE_REPORT_DIR:-$ROOT/build/$VERSION}"
DIST="${DESKPET_RELEASE_DIST_DIR:-$ROOT/dist}"
ELECTRON_SRC="$ROOT/standalone/electron/node_modules/electron/dist/Electron.app"

need() { [ -e "$1" ] || { echo "missing: $1" >&2; exit 1; }; }
need "$ELECTRON_SRC"
need "$ROOT/client.js"
need "$ROOT/index.js"
need "$ROOT/standalone/electron/dictation/dictate"
need "$ROOT/node_modules/@deepseek-ai/schemastery"

# Stage on a local volume so Finder metadata cannot reappear while signing.
BUILD="$(mktemp -d /tmp/deskpet-release-$VERSION.XXXXXX)"
APP="$BUILD/DeskPet.app"
APPDIR="$APP/Contents/Resources/app"
PLUGIN="$BUILD/plugin/dsh-deskpet"
echo "==> staging in $BUILD"
mkdir -p "$REPORT" "$DIST" "$APPDIR" "$PLUGIN"

# ── 1. Electron shell ────────────────────────────────────────────────────
ditto --norsrc --noextattr "$ELECTRON_SRC" "$APP"
mv "$APP/Contents/MacOS/Electron" "$APP/Contents/MacOS/DeskPet"
cp "$ROOT/standalone/electron/assets/DeskPet.icns" "$APP/Contents/Resources/DeskPet.icns"

PLIST="$APP/Contents/Info.plist"
plist_set() {
  local key="$1" value="$2"
  /usr/libexec/PlistBuddy -c "Set :$key $value" "$PLIST" >/dev/null 2>&1 || \
    /usr/libexec/PlistBuddy -c "Add :$key string $value" "$PLIST" >/dev/null
}
plist_bool() {
  local key="$1" value="$2"
  /usr/libexec/PlistBuddy -c "Set :$key $value" "$PLIST" >/dev/null 2>&1 || \
    /usr/libexec/PlistBuddy -c "Add :$key bool $value" "$PLIST" >/dev/null
}
plist_set CFBundleExecutable DeskPet
plist_set CFBundleName DeskPet
plist_set CFBundleDisplayName 桌宠
plist_set CFBundleIdentifier com.deskpet.companion
plist_set CFBundleShortVersionString "$VERSION"
plist_set CFBundleVersion "$VERSION"
plist_set LSMinimumSystemVersion 11.0
plist_set NSMicrophoneUsageDescription "用于录制你说的话并转成文字。只在点击「开始录音」时使用，录音在本机处理。"
plist_set NSSpeechRecognitionUsageDescription "用于把你说的普通话识别成文字。识别在本机离线完成，只在点击「开始录音」时使用。"
plist_set NSHumanReadableCopyright "Copyright © 2026 DeskPet"
plist_set CFBundleIconFile DeskPet.icns
plist_bool LSUIElement true

# ── 2. Runtime payload (same allowlist the previous DMGs used) ──────────
cp "$ROOT/client.js" "$APPDIR/client.js"
cp "$ROOT/index.js" "$APPDIR/index.js"
cp "$ROOT/cordis.patch.yml" "$APPDIR/cordis.patch.yml"
cp "$ROOT/icon.svg" "$APPDIR/icon.svg"
cp "$ROOT/THIRD-PARTY-NOTICES.md" "$APPDIR/THIRD-PARTY-NOTICES.md"
cp -R "$ROOT/assets" "$APPDIR/assets"
cp -R "$ROOT/locale" "$APPDIR/locale"
cp -R "$ROOT/src" "$APPDIR/src"

mkdir -p "$APPDIR/standalone/electron" "$APPDIR/standalone/runtime"
for f in main.js preload.js renderer.js renderer.html roam-window.js runtime-host.mjs start.mjs mock-server.mjs run.sh README.md 用户安装说明.md package.json; do
  cp "$ROOT/standalone/electron/$f" "$APPDIR/standalone/electron/$f"
done
cp "$ROOT/standalone/electron/启动桌宠.command" "$APPDIR/standalone/electron/启动桌宠.command"
chmod +x "$APPDIR/standalone/electron/启动桌宠.command"
cp -R "$ROOT/standalone/electron/assets" "$APPDIR/standalone/electron/assets"
cp -R "$ROOT/standalone/electron/vendor" "$APPDIR/standalone/electron/vendor"
cp -R "$ROOT/standalone/electron/dictation" "$APPDIR/standalone/electron/dictation"
chmod +x "$APPDIR/standalone/electron/dictation/dictate"
cp -R "$ROOT/standalone/runtime/." "$APPDIR/standalone/runtime/"

# Self-contained Node deps (dereference the profile symlinks).
mkdir -p "$APPDIR/node_modules/@deepseek-ai"
for pkg in schemastery cosmokit; do
  src="$ROOT/node_modules/@deepseek-ai/$pkg"
  [ -e "$src" ] || src="$HOME/.dsh/profiles/desktop/node_modules/@deepseek-ai/$pkg"
  need "$src"
  cp -RL "$src" "$APPDIR/node_modules/@deepseek-ai/$pkg"
done

# App package.json: Electron entrypoint, release version, no dev scripts.
node - "$ROOT/package.json" "$APPDIR/package.json" "$VERSION" <<'NODE'
const fs = require('node:fs')
const [src, dst, version] = process.argv.slice(2)
const pkg = JSON.parse(fs.readFileSync(src, 'utf8'))
pkg.version = version
pkg.main = 'standalone/electron/main.js'
pkg.scripts = { start: 'electron .' }
delete pkg.devDependencies
fs.writeFileSync(dst, JSON.stringify(pkg, null, 2) + '\n')
NODE

# ── 3. Sign (ad-hoc; no Apple Developer ID is available) ─────────────────
echo "==> codesign (ad-hoc)"
find "$APP" -name .DS_Store -delete 2>/dev/null || true
# ditto preserves FinderInfo from the Electron source; codesign rejects it.
xattr -cr "$APP"
xattr -cr "$APP"
codesign --force --deep --sign - "$APP"
codesign --verify --deep --strict --verbose=2 "$APP"

# ── 4. DMG ───────────────────────────────────────────────────────────────
DMG_STAGE="$BUILD/dmg"
mkdir -p "$DMG_STAGE"
ditto "$APP" "$DMG_STAGE/DeskPet.app"
ln -sfn /Applications "$DMG_STAGE/Applications"
cp "$ROOT/build/如何安装-0.1.9.txt" "$DMG_STAGE/如何安装.txt"
cp "$ROOT/THIRD-PARTY-NOTICES.md" "$DMG_STAGE/THIRD-PARTY-NOTICES.md"

DMG="$DIST/DeskPet-$VERSION.dmg"
STAGED_DMG="$BUILD/DeskPet-$VERSION.dmg"
echo "==> hdiutil create $STAGED_DMG"
hdiutil create -volname "桌宠 DeskPet" -srcfolder "$DMG_STAGE" -ov -format UDZO \
  -imagekey zlib-level=9 "$STAGED_DMG"
cp "$STAGED_DMG" "$DMG"

# ── 5. DSH plugin package ───────────────────────────────────────────────
echo "==> plugin package"
for f in package.json index.js client.js cordis.patch.yml icon.svg README.md THIRD-PARTY-NOTICES.md; do
  cp "$ROOT/$f" "$PLUGIN/$f"
done
cp -R "$ROOT/assets" "$PLUGIN/assets"
cp -R "$ROOT/locale" "$PLUGIN/locale"
cp -R "$ROOT/src" "$PLUGIN/src"

PLUGIN_ROOT="$BUILD/plugin-package/DeskPet-DSH-Plugin-$VERSION"
mkdir -p "$PLUGIN_ROOT"
cp -R "$PLUGIN" "$PLUGIN_ROOT/dsh-deskpet"
cp "$ROOT/build/DSH-插件安装说明-0.1.9.md" "$PLUGIN_ROOT/安装说明.md"
ditto -c -k --norsrc --keepParent "$PLUGIN_ROOT" "$DIST/DeskPet-DSH-Plugin-$VERSION.zip"

# npm tarball (canonical install spec for `dsh plugin add`).
( cd "$PLUGIN" && npm_config_cache="$BUILD/.npm-cache" npm pack --pack-destination "$DIST" >/dev/null )
TARBALL="$(ls -t "$DIST"/dsh-deskpet-"$VERSION".tgz 2>/dev/null | head -1 || true)"
if [ -z "$TARBALL" ]; then
  # npm normalizes scoped/odd names; fall back to the newest tgz this run.
  TARBALL="$(ls -t "$DIST"/*"$VERSION"*.tgz 2>/dev/null | head -1 || true)"
fi
[ -n "$TARBALL" ] || { echo "npm pack produced no tarball" >&2; exit 1; }

echo "==> verify"
hdiutil verify "$DMG" >/dev/null
codesign --verify --deep --strict "$APP"
echo "==> sha256"
shasum -a 256 "$DMG" "$DIST/DeskPet-DSH-Plugin-$VERSION.zip" "$TARBALL" | tee "$REPORT/SHA256SUMS.txt"
echo "==> done"
