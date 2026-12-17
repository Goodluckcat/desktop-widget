#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Uninstall the desktop widget extension. Pass --purge to also delete notes/config.
set -euo pipefail

UUID="desktop-widget@local"
DEST="$HOME/.local/share/gnome-shell/extensions/$UUID"
DATA="$HOME/.local/share/desktop-widget"

gnome-extensions disable "$UUID" 2>/dev/null || true

python3 - "$UUID" <<'PY' || true
import sys
from gi.repository import Gio

uuid = sys.argv[1]
settings = Gio.Settings.new('org.gnome.shell')
for key in ('enabled-extensions', 'disabled-extensions'):
    values = list(settings.get_strv(key))
    if uuid in values:
        settings.set_strv(key, [v for v in values if v != uuid])
PY

rm -rf "$DEST"
echo "已移除扩展：$DEST"

if [ "${1:-}" = "--purge" ]; then
    rm -rf "$DATA"
    echo "已删除数据目录：$DATA"
else
    echo "保留数据目录（便签与配置）：$DATA"
    echo "如需一并删除，请重新运行：$0 --purge"
fi
