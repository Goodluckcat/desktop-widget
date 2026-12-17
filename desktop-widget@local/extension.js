// SPDX-License-Identifier: GPL-3.0-or-later
// Desktop dashboard widget for GNOME Shell 50 (Ubuntu 26.04).
// Shows CPU / memory / disk usage, date & time, schedule (ICS) and a sticky note.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import {parseCalendar, formatEvent, localMidnight} from './ics.js';

const DATA_DIR = GLib.build_filenamev([GLib.get_user_data_dir(), 'desktop-widget']);
const CONFIG_PATH = GLib.build_filenamev([DATA_DIR, 'config.json']);
const NOTES_PATH = GLib.build_filenamev([DATA_DIR, 'notes.txt']);
const SAMPLE_ICS = GLib.build_filenamev([DATA_DIR, 'schedule.ics']);
const EDS_ICS = GLib.build_filenamev([GLib.get_user_data_dir(), 'evolution/calendar/system/calendar.ics']);

// Content width of the card (CSS padding and border are added outside this).
const CONTENT_WIDTH = 300;
const BAR_HEIGHT = 6;
const MARGIN = 24;
const CORNERS = ['top-right', 'top-left', 'bottom-right', 'bottom-left'];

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

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function ensureDir() {
    GLib.mkdir_with_parents(DATA_DIR, 0o755);
}

function readTextFile(path) {
    try {
        const [ok, bytes] = Gio.File.new_for_path(path).load_contents(null);
        if (!ok)
            return '';
        return new TextDecoder().decode(bytes);
    } catch {
        return '';
    }
}

function writeTextFile(path, text) {
    ensureDir();
    // g_file_replace_contents() rejects a zero-length buffer (GJS passes NULL),
    // so represent an empty file as a single newline.
    const payload = text.length ? text : '\n';
    try {
        Gio.File.new_for_path(path).replace_contents(
            new TextEncoder().encode(payload), null, false,
            Gio.FileCreateFlags.REPLACE_DESTINATION, null);
        return true;
    } catch (e) {
        logError(e, `desktop-widget: cannot write ${path}`);
        return false;
    }
}

function normalizeCoord(value) {
    if (value === null || value === undefined || value === '')
        return null;
    const num = Number(value);
    return Number.isFinite(num) ? Math.round(num) : null;
}

function normalizeConfig(input) {
    const source = input && typeof input === 'object' ? input : {};
    const cfg = {...DEFAULTS, ...source};
    cfg.refresh = Math.min(10, Math.max(1, Math.round(Number(cfg.refresh) || DEFAULTS.refresh)));
    cfg.x = normalizeCoord(cfg.x);
    cfg.y = normalizeCoord(cfg.y);
    if (!CORNERS.includes(cfg.corner))
        cfg.corner = DEFAULTS.corner;
    cfg.showMetrics = !!cfg.showMetrics;
    cfg.showSchedule = !!cfg.showSchedule;
    cfg.showNotes = !!cfg.showNotes;
    cfg.schedulePath = typeof cfg.schedulePath === 'string' ? cfg.schedulePath.trim() : '';
    return cfg;
}

function parseConfigText(raw) {
    if (!raw || !raw.trim())
        return null;
    try {
        return normalizeConfig(JSON.parse(raw));
    } catch {
        return null;
    }
}

function pad2(n) {
    return String(n).padStart(2, '0');
}

function clockText(date) {
    return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function oneLine(text) {
    return text.replace(/\s+/g, ' ').trim();
}

function truncate(text, max) {
    return text.length > max ? `${text.slice(0, max)}…` : text;
}

function buildDemoICS() {
    const now = new Date();
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const stamp = d => {
        const date = [d.getFullYear(), pad2(d.getMonth() + 1), pad2(d.getDate())].join('');
        return `${date}T${pad2(d.getHours())}${pad2(d.getMinutes())}00`;
    };
    const ev = (uid, start, minutes, summary) => [
        'BEGIN:VEVENT',
        `UID:${uid}@desktop-widget`,
        `DTSTART:${stamp(start)}`,
        `DTEND:${stamp(new Date(start.getTime() + minutes * 60000))}`,
        `SUMMARY:${summary}`,
        'END:VEVENT',
    ];
    const nextHour = new Date(now.getTime() + 3600000);
    const today = new Date(day);
    today.setHours(nextHour.getDate() === day.getDate() ? nextHour.getHours() : 23,
        nextHour.getDate() === day.getDate() ? nextHour.getMinutes() : 30);
    const tomorrow = new Date(day.getTime() + 86400000);
    tomorrow.setHours(9, 0);
    return [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'PRODID:-//desktop-widget//demo//CN',
        ...ev('demo-1', today, 45, '团队晨会（示例日程）'),
        ...ev('demo-2', tomorrow, 60, '项目周会（示例日程）'),
        'END:VCALENDAR',
        '',
    ].join('\r\n');
}

// ---------------------------------------------------------------------------
// Widget
// ---------------------------------------------------------------------------

class DesktopWidget {
    constructor(extPath) {
        this._destroyed = false;
        this._extPath = extPath || '';
        this._parent = null;
        this._stackGroup = null;
        this._restackIdle = 0;
        this._root = null;
        this._timer = 0;
        this._pendingIdle = 0;
        this._ticks = 0;
        this._dirWatches = new Map();
        this._signals = [];
        this._events = [];
        this._cpuPrev = null;
        this._metrics = {};
        this._dragState = null;
        this._configText = '';

        ensureDir();
        this._initConfig();
        this._notes = readTextFile(NOTES_PATH);
        if (!GLib.file_test(NOTES_PATH, GLib.FileTest.EXISTS))
            writeTextFile(NOTES_PATH, '');
        if (!GLib.file_test(SAMPLE_ICS, GLib.FileTest.EXISTS))
            writeTextFile(SAMPLE_ICS, buildDemoICS());

        this._buildUI();
        this._applyConfigVisibility();
        this._attachToDesktop();

        this._updateClock();
        this._renderNotes();
        this._updateMetrics();
        this._reloadSchedule();
        this._placeInitial();
        this._connectSignals();
        this._setupMonitors();
        this._startTimer();
    }

    // -- config ------------------------------------------------------------

    _initConfig() {
        const raw = readTextFile(CONFIG_PATH);
        this._configText = raw;
        if (!raw.trim()) {
            this._config = normalizeConfig({});
            this._writeConfig(this._config);
            return;
        }
        this._config = parseConfigText(raw) ?? normalizeConfig({});
    }

    _writeConfig(cfg) {
        const text = JSON.stringify(cfg, null, 2);
        this._configText = text;
        writeTextFile(CONFIG_PATH, text);
    }

    _applyConfigVisibility() {
        this._metricsBox.visible = !!this._config.showMetrics;
        this._scheduleBox.visible = !!this._config.showSchedule;
        this._notesBox.visible = !!this._config.showNotes;
    }

    _applyExternalConfig(next) {
        const prev = this._config;
        this._config = next;
        this._applyConfigVisibility();
        const positionChanged = prev.x !== next.x || prev.y !== next.y || prev.corner !== next.corner;
        if (positionChanged && !this._dragState)
            this._placeInitial();
        this._syncDirWatches();
        this._updateMetrics();
        this._reloadSchedule();
    }

    // -- construction ------------------------------------------------------

    _addDivider(parent) {
        const divider = new St.Widget({style_class: 'dw-divider'});
        divider.set_size(CONTENT_WIDTH, 1);
        parent.add_child(divider);
    }

    _sectionTitle(text) {
        return new St.Label({
            text,
            style_class: 'dw-section-title',
            x_align: Clutter.ActorAlign.START,
        });
    }

    _buildUI() {
        this._root = new St.BoxLayout({
            vertical: true,
            style_class: 'dw-root',
            reactive: true,
            track_hover: true,
        });

        // Clock
        this._timeLabel = new St.Label({
            text: '',
            style_class: 'dw-time',
            x_align: Clutter.ActorAlign.START,
        });
        this._dateLabel = new St.Label({
            text: '',
            style_class: 'dw-date',
            x_align: Clutter.ActorAlign.START,
        });
        this._root.add_child(this._timeLabel);
        this._root.add_child(this._dateLabel);
        this._addDivider(this._root);

        // Metrics
        this._metricsBox = new St.BoxLayout({vertical: true, style_class: 'dw-section'});
        this._metricsBox.add_child(this._sectionTitle('系统状态'));
        const metricDefs = [
            ['cpu', 'CPU'],
            ['mem', '内存'],
            ['disk', '磁盘'],
        ];
        for (const [key, title] of metricDefs) {
            const box = new St.BoxLayout({vertical: true, style_class: 'dw-metric'});
            const head = new St.BoxLayout({vertical: false, style_class: 'dw-metric-head'});
            const name = new St.Label({
                text: title,
                style_class: 'dw-metric-name',
                x_expand: true,
                x_align: Clutter.ActorAlign.START,
            });
            const value = new St.Label({
                text: '—',
                style_class: 'dw-metric-value',
                x_align: Clutter.ActorAlign.END,
            });
            head.add_child(name);
            head.add_child(value);
            box.add_child(head);

            const bar = new St.Widget({style_class: 'dw-bar-bg'});
            bar.set_size(CONTENT_WIDTH, BAR_HEIGHT);
            const fill = new St.Widget({style_class: 'dw-bar-fill'});
            fill.set_size(0, BAR_HEIGHT);
            fill.set_position(0, 0);
            bar.add_child(fill);
            box.add_child(bar);
            this._metricsBox.add_child(box);
            this._metrics[key] = {value, fill};
        }
        this._root.add_child(this._metricsBox);
        this._addDivider(this._root);

        // Schedule
        this._scheduleBox = new St.BoxLayout({vertical: true, style_class: 'dw-section'});
        const scheduleHead = new St.BoxLayout({vertical: false, style_class: 'dw-notes-head'});
        scheduleHead.add_child(this._sectionTitle('日程'));
        scheduleHead.add_child(new St.Widget({x_expand: true}));
        const scheduleEditButton = new St.Button({
            label: '编辑',
            style_class: 'dw-mini-btn',
            can_focus: true,
        });
        scheduleEditButton.connect('clicked', () => this._openScheduleEditor());
        this._scheduleEditButton = scheduleEditButton;
        scheduleHead.add_child(scheduleEditButton);
        this._scheduleBox.add_child(scheduleHead);
        this._scheduleLabel = new St.Label({
            text: '加载中…',
            style_class: 'dw-schedule-item',
            x_align: Clutter.ActorAlign.START,
        });
        this._scheduleLabel.clutter_text.line_wrap = true;
        this._scheduleLabel.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        this._scheduleLabel.set_width(CONTENT_WIDTH);
        this._scheduleBox.add_child(this._scheduleLabel);
        this._root.add_child(this._scheduleBox);
        this._addDivider(this._root);

        // Sticky note
        this._notesBox = new St.BoxLayout({vertical: true, style_class: 'dw-section'});
        const notesHead = new St.BoxLayout({vertical: false, style_class: 'dw-notes-head'});
        notesHead.add_child(this._sectionTitle('便签'));
        notesHead.add_child(new St.Widget({x_expand: true}));
        const editButton = new St.Button({
            label: '编辑',
            style_class: 'dw-mini-btn',
            can_focus: true,
        });
        editButton.connect('clicked', () => this._openNotes());
        this._editButton = editButton;
        notesHead.add_child(editButton);
        this._notesBox.add_child(notesHead);

        this._noteButton = new St.Button({
            style_class: 'dw-note',
            x_expand: true,
            can_focus: true,
        });
        this._noteLabel = new St.Label({
            text: '',
            style_class: 'dw-note-text',
            x_align: Clutter.ActorAlign.START,
        });
        this._noteLabel.clutter_text.line_wrap = true;
        this._noteLabel.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        this._noteLabel.set_width(CONTENT_WIDTH - 20);
        this._noteButton.set_child(this._noteLabel);
        this._noteButton.connect('clicked', () => this._openNotes());
        this._notesBox.add_child(this._noteButton);
        this._root.add_child(this._notesBox);

        // Drag anywhere on the card background (buttons keep their clicks).
        this._root.connect('button-press-event', (actor, event) => this._onPress(actor, event));
        this._root.connect('motion-event', (actor, event) => this._onMotion(actor, event));
        this._root.connect('button-release-event', (actor, event) => this._onRelease(actor, event));
    }

    // -- dragging ----------------------------------------------------------

    _isWithin(actor, ancestor) {
        for (let a = actor; a; a = a.get_parent()) {
            if (a === ancestor)
                return true;
        }
        return false;
    }

    _releaseGrab() {
        if (this._dragGrab) {
            try {
                this._dragGrab.dismiss();
            } catch { /* already dismissed */ }
            this._dragGrab = null;
        }
    }

    _onPress(actor, event) {
        if (event.get_button() !== 1)
            return Clutter.EVENT_PROPAGATE;
        const [px, py] = event.get_coords();

        // Let the note / edit buttons handle their own clicks.
        const picked = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, px, py);
        if (this._isWithin(picked, this._noteButton) ||
            this._isWithin(picked, this._editButton) ||
            this._isWithin(picked, this._scheduleEditButton))
            return Clutter.EVENT_PROPAGATE;

        this._releaseGrab();
        const [ax, ay] = actor.get_position();
        this._dragState = {px, py, ax, ay, moved: false};
        // Grab the pointer so motion events keep coming even when the
        // cursor leaves the card while dragging.
        try {
            this._dragGrab = global.stage.grab(actor) || null;
        } catch {
            this._dragGrab = null;
        }
        return Clutter.EVENT_STOP;
    }

    _onMotion(actor, event) {
        const drag = this._dragState;
        if (!drag)
            return Clutter.EVENT_PROPAGATE;
        if (this._dragGrab?.is_revoked?.()) {
            this._dragGrab = null;
            this._dragState = null;
            return Clutter.EVENT_PROPAGATE;
        }
        const [px, py] = event.get_coords();
        const dx = px - drag.px;
        const dy = py - drag.py;
        if (!drag.moved && Math.abs(dx) + Math.abs(dy) < 3)
            return Clutter.EVENT_STOP;
        drag.moved = true;
        const bounds = this._workArea();
        const width = actor.get_width() || 334;
        const height = actor.get_height() || 400;
        if (bounds) {
            const maxX = bounds.x + bounds.width - width;
            const maxY = bounds.y + bounds.height - height;
            const x = Math.min(Math.max(drag.ax + dx, bounds.x), Math.max(bounds.x, maxX));
            const y = Math.min(Math.max(drag.ay + dy, bounds.y), Math.max(bounds.y, maxY));
            actor.set_position(Math.round(x), Math.round(y));
        } else {
            actor.set_position(Math.round(drag.ax + dx), Math.round(drag.ay + dy));
        }
        return Clutter.EVENT_STOP;
    }

    _onRelease(actor, event) {
        const drag = this._dragState;
        if (!drag)
            return Clutter.EVENT_PROPAGATE;
        this._dragState = null;
        this._releaseGrab();
        if (drag.moved) {
            const [x, y] = actor.get_position();
            this._config.x = Math.round(x);
            this._config.y = Math.round(y);
            this._writeConfig(this._config);
        }
        return Clutter.EVENT_STOP;
    }

    // -- positioning -------------------------------------------------------

    // Usable area of the primary monitor (excludes the top panel and dock).
    _workArea() {
        const mon = Main.layoutManager.primaryMonitor;
        if (!mon)
            return null;
        try {
            const wa = Main.layoutManager.getWorkAreaForMonitor(mon.index);
            if (wa && wa.width > 0 && wa.height > 0) {
                return {
                    x: wa.x ?? mon.x,
                    y: wa.y ?? mon.y,
                    width: wa.width,
                    height: wa.height,
                };
            }
        } catch { /* fall back to the full monitor */ }
        return {x: mon.x, y: mon.y, width: mon.width, height: mon.height};
    }

    _clampTo(x, y, width, height) {
        const bounds = this._workArea();
        if (!bounds)
            return;
        const maxX = bounds.x + bounds.width - width;
        const maxY = bounds.y + bounds.height - height;
        x = Math.min(Math.max(x, bounds.x), Math.max(bounds.x, maxX));
        y = Math.min(Math.max(y, bounds.y), Math.max(bounds.y, maxY));
        this._root.set_position(Math.round(x), Math.round(y));
    }

    _placeInitial() {
        if (this._destroyed || !this._root)
            return;
        const bounds = this._workArea();
        if (!bounds)
            return;
        let width = 334;
        let height = 400;
        try {
            const [, natW] = this._root.get_preferred_width(-1);
            const [, natH] = this._root.get_preferred_height(natW);
            if (natW > 0)
                width = natW;
            if (natH > 0 && natH < 10000)
                height = natH;
        } catch { /* keep fallback sizes */ }

        if (this._config.x !== null && this._config.y !== null) {
            this._clampTo(this._config.x, this._config.y, width, height);
            return;
        }
        const corner = this._config.corner || 'top-right';
        const x = corner.includes('left')
            ? bounds.x + MARGIN
            : bounds.x + bounds.width - width - MARGIN;
        const y = corner.includes('bottom')
            ? bounds.y + bounds.height - height - MARGIN
            : bounds.y + MARGIN;
        this._clampTo(x, y, width, height);
    }

    // -- desktop layer stacking -------------------------------------------

    // The desktop icons (DING) live in a MetaWindowActor inside the same
    // MetaWindowGroup as the wallpaper. To stay above the icons but below
    // normal application windows, the widget is added to that group and
    // re-stacked between desktop-layer windows and the lowest normal window.
    _attachToDesktop() {
        let stackGroup = null;
        try {
            const bg = Main.layoutManager._backgroundGroup;
            const candidate = bg?.get_parent?.() ?? null;
            if (candidate &&
                typeof candidate.set_child_below_sibling === 'function' &&
                typeof candidate.set_child_above_sibling === 'function')
                stackGroup = candidate;
        } catch { /* fall back to the background group */ }

        if (stackGroup) {
            this._parent = stackGroup;
            this._stackGroup = stackGroup;
        } else {
            this._parent = Main.layoutManager._backgroundGroup ?? Main.uiGroup;
            this._stackGroup = null;
        }
        this._parent.add_child(this._root);
        if (this._stackGroup)
            this._syncStack();
    }

    _syncStack() {
        if (this._destroyed || !this._stackGroup || !this._root)
            return;
        try {
            const group = this._stackGroup;
            const root = this._root;
            const children = group.get_children();
            const desktopType = Meta.WindowType?.DESKTOP ?? 1;

            let rootIndex = -1;
            let lowestNormalIndex = -1;
            for (let i = 0; i < children.length; i++) {
                const child = children[i];
                if (child === root) {
                    rootIndex = i;
                    continue;
                }
                if (lowestNormalIndex !== -1)
                    continue;
                let win = null;
                try {
                    win = child.get_meta_window?.() ?? null;
                } catch { /* not a window actor */ }
                if (win && win.get_window_type() !== desktopType)
                    lowestNormalIndex = i;
            }
            if (rootIndex === -1)
                return;

            if (lowestNormalIndex !== -1) {
                // Keep above every desktop-layer window, below the lowest app window.
                if (rootIndex !== lowestNormalIndex - 1)
                    group.set_child_below_sibling(root, children[lowestNormalIndex]);
            } else if (rootIndex !== children.length - 1) {
                // Only desktop windows exist: put the widget on top of them.
                const topOther = children[children.length - 1];
                if (topOther && topOther !== root)
                    group.set_child_above_sibling(root, topOther);
            }
        } catch (e) {
            logError(e, 'desktop-widget: cannot sync stacking order');
        }
    }

    _scheduleStackSync() {
        if (this._destroyed)
            return;
        this._syncStack();
        if (!this._restackIdle) {
            this._restackIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                this._restackIdle = 0;
                if (!this._destroyed)
                    this._syncStack();
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    _connectSignals() {
        this._signals.push([Main.layoutManager, Main.layoutManager.connect('monitors-changed', () => {
            if (!this._destroyed)
                this._placeInitial();
        })]);
        if (this._stackGroup) {
            this._signals.push([global.display, global.display.connect('restacked', () => {
                this._scheduleStackSync();
            })]);
            try {
                this._signals.push([global.display, global.display.connect('window-created', () => {
                    this._scheduleStackSync();
                })]);
            } catch { /* signal not available */ }
        }
    }

    // -- clocks and metrics ------------------------------------------------

    _startTimer() {
        this._ticks = 0;
        this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1, () => {
            if (this._destroyed)
                return GLib.SOURCE_REMOVE;
            this._updateClock();
            if (this._stackGroup)
                this._syncStack();
            const every = Math.max(1, this._config.refresh || 2);
            if (this._ticks % every === 0 && this._ticks > 0)
                this._updateMetrics();
            if (this._ticks > 0 && this._ticks % 15 === 0)
                this._refreshFromDisk();
            this._ticks++;
            return GLib.SOURCE_CONTINUE;
        });
    }

    _updateClock() {
        const now = new Date();
        this._timeLabel.text = clockText(now);
        const week = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
        this._dateLabel.text = `${now.getFullYear()}年${now.getMonth() + 1}月${now.getDate()}日 ${week[now.getDay()]}`;
    }

    _setBar(key, percent, text) {
        const metric = this._metrics[key];
        if (!metric)
            return;
        const pct = Math.max(0, Math.min(100, Number.isFinite(percent) ? percent : 0));
        metric.value.text = text;
        metric.fill.set_size(Math.max(0, Math.round(CONTENT_WIDTH * pct / 100)), BAR_HEIGHT);
        const cls = pct >= 85 ? 'dw-bar-fill crit' : pct >= 60 ? 'dw-bar-fill warn' : 'dw-bar-fill';
        if (metric.fill.style_class !== cls)
            metric.fill.style_class = cls;
    }

    _readCpu() {
        const line = readTextFile('/proc/stat').split('\n')[0] || '';
        const parts = line.trim().split(/\s+/).slice(1, 9).map(Number);
        if (parts.length < 5 || parts.some(n => !Number.isFinite(n)))
            return 0;
        const idle = parts[3] + (parts[4] || 0);
        const total = parts.reduce((a, b) => a + b, 0);
        let usage = 0;
        if (this._cpuPrev) {
            const dt = total - this._cpuPrev.total;
            const di = idle - this._cpuPrev.idle;
            if (dt > 0)
                usage = Math.max(0, Math.min(100, (1 - di / dt) * 100));
        }
        this._cpuPrev = {total, idle};
        return usage;
    }

    _readMemory() {
        let total = 0;
        let available = 0;
        for (const line of readTextFile('/proc/meminfo').split('\n')) {
            const m = /^(MemTotal|MemAvailable):\s+(\d+)/.exec(line);
            if (!m)
                continue;
            if (m[1] === 'MemTotal')
                total = Number(m[2]);
            else
                available = Number(m[2]);
        }
        if (!total)
            return {percent: 0, text: '—'};
        const used = Math.max(0, total - available);
        const GiB = 1024 * 1024;
        return {
            percent: used / total * 100,
            text: `${(used / GiB).toFixed(1)}/${(total / GiB).toFixed(1)} GB`,
        };
    }

    _readDisk() {
        try {
            const info = Gio.File.new_for_path('/').query_filesystem_info(
                'filesystem::size,filesystem::free', null);
            const size = info.get_attribute_uint64('filesystem::size');
            const free = info.get_attribute_uint64('filesystem::free');
            if (!size)
                return {percent: 0, text: '—'};
            const used = size - free;
            const GiB = 1024 ** 3;
            return {
                percent: used / size * 100,
                text: `${(used / GiB).toFixed(0)}/${(size / GiB).toFixed(0)} GB`,
            };
        } catch {
            return {percent: 0, text: '—'};
        }
    }

    _updateMetrics() {
        if (this._destroyed || !this._config.showMetrics)
            return;
        const cpu = this._readCpu();
        this._setBar('cpu', cpu, `${cpu.toFixed(0)}%`);

        const mem = this._readMemory();
        this._setBar('mem', mem.percent, mem.text);

        const disk = this._readDisk();
        this._setBar('disk', disk.percent, disk.text);
    }

    // -- schedule ----------------------------------------------------------

    _parseSource(path) {
        try {
            const text = readTextFile(path);
            if (!text.includes('BEGIN:VEVENT'))
                return [];
            const today = localMidnight(new Date());
            return parseCalendar(text, today, new Date(today.getTime() + 8 * 86400000));
        } catch (e) {
            logError(e, `desktop-widget: cannot parse calendar ${path}`);
            return [];
        }
    }

    _reloadSchedule() {
        if (this._destroyed || !this._scheduleLabel || !this._config.showSchedule)
            return;

        const custom = (this._config.schedulePath || '').trim();
        let events = null;

        if (custom) {
            if (!GLib.file_test(custom, GLib.FileTest.EXISTS)) {
                this._events = [];
                this._scheduleLabel.text = '找不到自定义日程文件';
                return;
            }
            events = this._parseSource(custom);
        } else if (GLib.file_test(EDS_ICS, GLib.FileTest.EXISTS) &&
                   readTextFile(EDS_ICS).includes('BEGIN:VEVENT')) {
            events = this._parseSource(EDS_ICS);
        }

        // No real calendar content yet: show the bundled demo file instead.
        if (events === null)
            events = this._parseSource(SAMPLE_ICS);

        this._events = events;
        this._renderSchedule();
    }

    _renderSchedule() {
        if (this._destroyed || !this._scheduleLabel)
            return;
        const now = new Date();
        const today = localMidnight(now);
        const tomorrow = new Date(today.getTime() + 86400000);
        const events = this._events;
        const lines = [];

        const todayEvents = events.filter(e => e.start < tomorrow && e.end > now);
        if (!todayEvents.length && events.length)
            lines.push('今天暂无日程');
        for (const e of todayEvents.slice(0, 3)) {
            const time = e.allDay ? '全天' : clockText(e.start);
            lines.push(`• ${time}  ${truncate(oneLine(e.summary), 16)}`);
        }

        const upcoming = events.filter(e => e.start >= tomorrow).slice(0, 2);
        for (const e of upcoming)
            lines.push(`• ${truncate(oneLine(formatEvent(e, now)), 20)}`);

        if (!lines.length)
            lines.push('近期暂无日程');

        this._scheduleLabel.text = lines.join('\n');
    }

    _openScheduleEditor() {
        const script = this._extPath
            ? GLib.build_filenamev([this._extPath, 'schedule_editor.py'])
            : '';
        if (!script || !GLib.file_test(script, GLib.FileTest.EXISTS)) {
            Main.notify('桌面仪表盘', '找不到日程编辑器，请重新运行 install.sh。');
            return;
        }

        const custom = (this._config.schedulePath || '').trim();
        let target = custom;
        if (!target) {
            if (GLib.file_test(EDS_ICS, GLib.FileTest.EXISTS) &&
                readTextFile(EDS_ICS).includes('BEGIN:VEVENT')) {
                Main.notify('桌面仪表盘', '当前日程来自 Evolution 日历，请在 Evolution 中编辑。');
                return;
            }
            if (!GLib.file_test(SAMPLE_ICS, GLib.FileTest.EXISTS))
                writeTextFile(SAMPLE_ICS, buildDemoICS());
            target = SAMPLE_ICS;
        }

        try {
            const launcher = new Gio.SubprocessLauncher({
                flags: Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE,
            });
            launcher.setenv('DW_SCHEDULE_PATH', target, true);
            launcher.spawnv(['python3', script]);
        } catch (e) {
            logError(e, 'desktop-widget: cannot launch schedule editor');
            Main.notify('桌面仪表盘', `无法打开日程编辑器，可手动编辑：${target}`);
        }
    }

    // -- notes -------------------------------------------------------------

    _renderNotes() {
        if (this._destroyed || !this._noteLabel)
            return;
        const text = this._notes.replace(/\r\n/g, '\n').trim();
        this._noteLabel.text = text ? truncate(text, 90) : '点击这里添加便签…';
    }

    _openNotes() {
        ensureDir();
        if (!GLib.file_test(NOTES_PATH, GLib.FileTest.EXISTS))
            writeTextFile(NOTES_PATH, this._notes || '');
        try {
            const uri = GLib.filename_to_uri(NOTES_PATH, null);
            Gio.AppInfo.launch_default_for_uri(uri, null);
            return;
        } catch (e) {
            logError(e, 'desktop-widget: default handler failed, trying xdg-open');
        }
        try {
            Gio.Subprocess.new(
                ['xdg-open', NOTES_PATH],
                Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE);
            return;
        } catch (e) {
            logError(e, 'desktop-widget: xdg-open failed');
        }
        Main.notify('桌面仪表盘', `无法打开文本编辑器，可手动编辑：${NOTES_PATH}`);
    }

    // -- file watching -----------------------------------------------------

    _queueRefresh() {
        if (this._destroyed || this._pendingIdle)
            return;
        this._pendingIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._pendingIdle = 0;
            if (!this._destroyed)
                this._refreshFromDisk();
            return GLib.SOURCE_REMOVE;
        });
    }

    _refreshFromDisk() {
        if (this._destroyed)
            return;

        const notes = readTextFile(NOTES_PATH);
        if (notes !== this._notes) {
            this._notes = notes;
            this._renderNotes();
        }

        const raw = readTextFile(CONFIG_PATH);
        if (raw && raw !== this._configText) {
            const parsed = parseConfigText(raw);
            if (parsed) {
                this._configText = raw;
                this._applyExternalConfig(parsed);
            }
        }

        this._reloadSchedule();
        this._syncDirWatches();
    }

    _desiredDirWatches() {
        // Map: directory path -> Set of basenames to react to.
        const desired = new Map();
        const add = (path, basename) => {
            if (!path || !basename)
                return;
            const dir = GLib.path_get_dirname(path);
            if (!desired.has(dir))
                desired.set(dir, new Set());
            desired.get(dir).add(basename);
        };
        for (const name of ['notes.txt', 'config.json', 'schedule.ics'])
            add(GLib.build_filenamev([DATA_DIR, name]), name);
        add(EDS_ICS, GLib.path_get_basename(EDS_ICS));
        const custom = (this._config.schedulePath || '').trim();
        if (custom && custom !== SAMPLE_ICS)
            add(custom, GLib.path_get_basename(custom));
        return desired;
    }

    _syncDirWatches() {
        if (this._destroyed)
            return;
        const desired = this._desiredDirWatches();

        // Drop monitors for directories that are no longer needed.
        for (const [dir, entry] of [...this._dirWatches]) {
            const names = desired.get(dir);
            if (!names) {
                try {
                    entry.monitor.cancel();
                } catch { /* already gone */ }
                this._dirWatches.delete(dir);
                continue;
            }
            entry.names = names;
        }

        for (const [dir, names] of desired) {
            if (this._dirWatches.has(dir))
                continue;
            if (!GLib.file_test(dir, GLib.FileTest.IS_DIR))
                continue;
            try {
                const monitor = Gio.File.new_for_path(dir).monitor_directory(
                    Gio.FileMonitorFlags.WATCH_MOVES, null);
                const entry = {monitor, names};
                monitor.connect('changed', (_monitor, file, otherFile) => {
                    const names = [
                        file ? file.get_basename() : '',
                        otherFile ? otherFile.get_basename() : '',
                    ];
                    if (names.some(name => name && entry.names.has(name)))
                        this._queueRefresh();
                });
                this._dirWatches.set(dir, entry);
            } catch (e) {
                logError(e, `desktop-widget: cannot monitor ${dir}`);
            }
        }
    }

    _setupMonitors() {
        this._syncDirWatches();
    }

    // -- teardown ----------------------------------------------------------

    destroy() {
        if (this._destroyed)
            return;
        this._destroyed = true;
        this._dragState = null;
        this._releaseGrab();

        if (this._timer) {
            GLib.source_remove(this._timer);
            this._timer = 0;
        }
        if (this._pendingIdle) {
            GLib.source_remove(this._pendingIdle);
            this._pendingIdle = 0;
        }
        if (this._restackIdle) {
            GLib.source_remove(this._restackIdle);
            this._restackIdle = 0;
        }
        for (const [dir, entry] of this._dirWatches) {
            try {
                entry.monitor.cancel();
            } catch { /* already gone */ }
        }
        this._dirWatches.clear();
        for (const [obj, id] of this._signals) {
            try {
                obj.disconnect(id);
            } catch { /* already gone */ }
        }
        this._signals = [];

        const root = this._root;
        this._root = null;
        if (root) {
            this._parent?.remove_child(root);
            root.destroy();
        }
        this._parent = null;
        this._stackGroup = null;
        this._metrics = {};
    }
}

// ---------------------------------------------------------------------------
// Extension entry point
// ---------------------------------------------------------------------------

export default class DesktopWidgetExtension extends Extension {
    enable() {
        ensureDir();
        this._widget = new DesktopWidget(this.path);
    }

    disable() {
        this._widget?.destroy();
        this._widget = null;
    }
}
