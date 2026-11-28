#!/bin/bash
# run.sh —— 在本机启动桌宠（macOS）。
#
# 两个坑，缺一个就打不开：
#   1. ELECTRON_RUN_AS_NODE=1 被 DSH 继承下来，会让 Electron 以纯 Node 跑
#      （require('electron') 返回 undefined，不弹窗也不报错）。必须清掉。
#   2. Electron 官方二进制在 Desktop（iCloud 目录）里会被反复加上
#      com.apple.fileprovider 元数据，签名失效后 AMFI 杀进程。所以二进制
#      放在 /tmp/el-test，代码仍在项目里。
#
# 二进制丢了就重建：
#   cp -R node_modules/electron/dist/Electron.app /tmp/el-test/
#   xattr -cr /tmp/el-test/Electron.app
#   codesign --force --deep --sign - /tmp/el-test/Electron.app

set -e
APP_DIR="$(cd "$(dirname "$0")" && pwd)"
EL="/tmp/el-test/Electron.app/Contents/MacOS/Electron"

if [ ! -x "$EL" ]; then
  echo "找不到 Electron 二进制：$EL" >&2
  echo "按 run.sh 头部注释里的三步重建。" >&2
  exit 1
fi

exec env -u ELECTRON_RUN_AS_NODE "$EL" "$APP_DIR" "$@"
