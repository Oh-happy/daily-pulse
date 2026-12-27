#!/bin/bash
set -euo pipefail

APP_PATH="/Applications/DailyPulse.app"

if [ ! -d "$APP_PATH" ]; then
  echo "未找到 $APP_PATH。"
  echo "请先将 DailyPulse.app 拖入「应用程序（Applications）」文件夹后再双击运行本脚本。"
  exit 1
fi

echo "正在移除 macOS 隔离属性（Quarantine）：$APP_PATH ..."
xattr -cr "$APP_PATH"

echo "正在启动 DailyPulse..."
open "$APP_PATH"
