#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Install / update the desktop widget GNOME Shell extension.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
UUID="desktop-widget@local"
SRC="$HERE/$UUID"
DEST="$HOME/.local/share/gnome-shell/extensions/$UUID"
DATA="$HOME/.local/share/desktop-widget"

if [ ! -f "$SRC/metadata.json" ]; then
    echo "找不到扩展源文件：$SRC/metadata.json" >&2
    exit 1
fi

if ! command -v gnome-extensions >/dev/null 2>&1; then
    echo "未找到 gnome-extensions，本扩展需要 GNOME Shell 50。" >&2
    exit 1
fi

mkdir -p "$DEST" "$DATA"
rm -rf "${DEST:?}"/*
cp -a "$SRC"/. "$DEST"/

# Seed the notes file with a friendly first-run message.
if [ ! -f "$DATA/notes.txt" ]; then
    printf '%s\n' '在桌面便签里记下重要事项。' > "$DATA/notes.txt"
fi

# Ensure the UUID is in org.gnome.shell enabled-extensions (idempotent).
# This is also what lets the extension auto-start after the next login.
python3 - "$UUID" <<'PY'
import sys
from gi.repository import Gio

uuid = sys.argv[1]
settings = Gio.Settings.new('org.gnome.shell')

enabled = list(settings.get_strv('enabled-extensions'))
if uuid not in enabled:
    enabled.append(uuid)
    settings.set_strv('enabled-extensions', enabled)

disabled = list(settings.get_strv('disabled-extensions'))
if uuid in disabled:
    settings.set_strv('disabled-extensions', [u for u in disabled if u != uuid])
PY

echo "已安装到：$DEST"

known() {
    gdbus call --session \
        --dest org.gnome.Shell.Extensions \
        --object-path /org/gnome/Shell/Extensions \
        --method org.gnome.Shell.Extensions.ListExtensions 2>/dev/null \
        | grep -q "'$UUID'"
}

if known; then
    # Running GNOME Shell keeps the already-imported ES modules; a disable /
    # enable cycle only restarts the old instance. It is still useful to make
    # sure the extension is active, but new code needs a re-login.
    gnome-extensions disable "$UUID" >/dev/null 2>&1 || true
    sleep 1
    if gnome-extensions enable "$UUID" >/dev/null 2>&1; then
        echo "扩展已重新启用。若这是更新后的首次安装，请【注销并重新登录】以加载新代码。"
    else
        echo "扩展已启用，但当前会话未激活；请【注销并重新登录】。"
    fi
else
    echo
    echo "GNOME Shell 50（Wayland）无法在运行中扫描新扩展。"
    echo "已把 $UUID 加入启用列表，请【注销并重新登录】后自动生效。"
fi

echo "查看状态：gnome-extensions info $UUID"
echo "打开设置：gnome-extensions prefs $UUID"
echo "日志排查：journalctl --user -b -g desktop-widget -o cat"
