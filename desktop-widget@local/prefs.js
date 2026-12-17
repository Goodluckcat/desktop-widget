// SPDX-License-Identifier: GPL-3.0-or-later
// Preferences for the desktop dashboard widget.

import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const CONFIG_PATH = GLib.build_filenamev([GLib.get_user_data_dir(), 'desktop-widget', 'config.json']);
const CORNERS = ['top-right', 'top-left', 'bottom-right', 'bottom-left'];
const CORNER_LABELS = ['右上角', '左上角', '右下角', '左下角'];

const DEFAULTS = {
    x: null,
    y: null,
    corner: 'top-right',
    refresh: 2,
    showMetrics: true,
    showSchedule: true,
    showNotes: true,
    schedulePath: '',
};

function readConfig() {
    try {
        const [ok, bytes] = Gio.File.new_for_path(CONFIG_PATH).load_contents(null);
        if (ok)
            return {...DEFAULTS, ...JSON.parse(new TextDecoder().decode(bytes))};
    } catch { /* fall through */ }
    return {...DEFAULTS};
}

function saveConfig(cfg) {
    try {
        GLib.mkdir_with_parents(GLib.path_get_dirname(CONFIG_PATH), 0o755);
        Gio.File.new_for_path(CONFIG_PATH).replace_contents(
            new TextEncoder().encode(JSON.stringify(cfg, null, 2)), null, false,
            Gio.FileCreateFlags.REPLACE_DESTINATION, null);
    } catch (e) {
        logError(e, 'desktop-widget prefs: cannot save config');
    }
}

export default class DesktopWidgetPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const cfg = readConfig();
        const update = () => saveConfig(cfg);

        window.set_title('桌面仪表盘设置');
        window.set_default_size(560, 640);

        const page = new Adw.PreferencesPage();

        // --- Display sections -------------------------------------------
        const display = new Adw.PreferencesGroup({title: '显示内容'});
        const makeSwitch = (title, subtitle, key) => {
            const row = new Adw.SwitchRow({title, subtitle});
            row.active = !!cfg[key];
            row.connect('notify::active', () => {
                cfg[key] = row.active;
                update();
            });
            display.add(row);
        };
        makeSwitch('系统状态', '显示 CPU、内存、磁盘占用', 'showMetrics');
        makeSwitch('日程', '显示今天的日程和未来 7 天安排', 'showSchedule');
        makeSwitch('便签', '显示便签纸内容', 'showNotes');
        page.add(display);

        // --- Appearance & position --------------------------------------
        const layout = new Adw.PreferencesGroup({title: '位置与刷新'});
        const cornerRow = new Adw.ComboRow({
            title: '停靠角落',
            subtitle: '拖动挂件后以实际位置为准；点“重置位置”可恢复角落停靠',
            model: Gtk.StringList.new(CORNER_LABELS),
            selected: Math.max(0, CORNERS.indexOf(cfg.corner || 'top-right')),
        });
        cornerRow.connect('notify::selected', () => {
            cfg.corner = CORNERS[cornerRow.selected] || 'top-right';
            cfg.x = null;
            cfg.y = null;
            update();
        });
        layout.add(cornerRow);

        const refreshRow = new Adw.SpinRow({
            title: '指标刷新间隔（秒）',
            subtitle: 'CPU、内存和磁盘的更新频率',
            adjustment: new Gtk.Adjustment({
                lower: 1, upper: 10, step_increment: 1, page_increment: 1,
                value: Number(cfg.refresh) || 2,
            }),
        });
        refreshRow.connect('notify::value', () => {
            cfg.refresh = Math.round(refreshRow.value);
            update();
        });
        layout.add(refreshRow);

        const resetRow = new Adw.ActionRow({title: '重置位置', subtitle: '清除拖动保存的位置'});
        const resetButton = new Gtk.Button({label: '重置', valign: Gtk.Align.CENTER});
        resetButton.connect('clicked', () => {
            cfg.x = null;
            cfg.y = null;
            update();
        });
        resetRow.add_suffix(resetButton);
        layout.add(resetRow);
        page.add(layout);

        // --- Calendar source --------------------------------------------
        const calendar = new Adw.PreferencesGroup({
            title: '日程来源',
            description: '填写 .ics 日历文件路径。留空时自动选择：Evolution 日历 → 本地示例文件。',
        });
        const entryRow = new Adw.EntryRow({title: '自定义 ICS 文件路径', text: cfg.schedulePath || ''});
        entryRow.connect('changed', () => {
            cfg.schedulePath = entryRow.text.trim();
            update();
        });
        calendar.add(entryRow);
        page.add(calendar);

        window.add(page);
    }
}
