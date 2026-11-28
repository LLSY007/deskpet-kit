#!/bin/bash
# ============================================================
# 桌宠自愈启动器（macOS 双击即用）
#
# 解决的问题：
#   如果本项目放在被 iCloud / File Provider 同步的目录（桌面、文稿等），
#   Electron.app 会被系统自动打上 com.apple.fileprovider.fpfs#P 扩展属性，
#   导致 dyld 在加载阶段卡死，窗口出不来。
#
# 做法：
#   每次启动时，用 ditto 把 Electron.app 复制到一个"非同步、稳定"的家目录位置
#   （默认 ~/Library/Application Support/DeskPet/Electron.app），剥离所有
#   资源分支 / 扩展属性 / quarantine，然后从那里启动。这样无论项目放在
#   桌面、文稿还是下载目录，都能正常开窗。
# ============================================================
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
APPDIR="$HERE"                                   # Electron app 根目录（含 main.js）
SRC_ELECTRON="$APPDIR/node_modules/electron/dist/Electron.app"
STABLE_DIR="${HOME}/Library/Application Support/DeskPet"
DST_ELECTRON="$STABLE_DIR/Electron.app"
BIN="$DST_ELECTRON/Contents/MacOS/Electron"

if [ ! -d "$SRC_ELECTRON" ]; then
  echo "[deskpet] 找不到 Electron： $SRC_ELECTRON"
  echo "[deskpet] 请先在本目录执行 npm install 安装 electron。"
  exit 1
fi

echo "[deskpet] 准备独立运行目录：$STABLE_DIR"
mkdir -p "$STABLE_DIR"

# 用 ditto 复制：--norsrc 剥资源分支、--noextattr 剥扩展属性（含 fpfs#P / quarantine）。
# 若目标已存在则先删掉，保证每次都是干净副本。
rm -rf "$DST_ELECTRON"
ditto --norsrc --noextattr --noqtn "$SRC_ELECTRON" "$DST_ELECTRON"
echo "[deskpet] Electron 已复制到独立目录，开始启动…"

# 关键：必须清掉 ELECTRON_RUN_AS_NODE（残留会让 require('electron') 拿不到 app），
# 并清掉可能干扰的 NODE_EXTRA_CA_CERTS。
exec env -u ELECTRON_RUN_AS_NODE NODE_EXTRA_CA_CERTS= \
  "$BIN" "$APPDIR" "$@"
