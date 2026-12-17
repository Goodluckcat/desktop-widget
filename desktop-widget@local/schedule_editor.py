#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Small GTK4/Adw editor for the desktop widget's local .ics schedule."""

import datetime
import os
import re
import sys
import uuid

import gi

gi.require_version('Gtk', '4.0')
gi.require_version('Adw', '1')
from gi.repository import Adw, GLib, Gtk  # noqa: E402

REPEAT_FREQS = ['', 'DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY']
REPEAT_LABELS = ['不重复', '每天', '每周', '每月', '每年']
REPEAT_NAMES = {
    'DAILY': '每天',
    'WEEKLY': '每周',
    'MONTHLY': '每月',
    'YEARLY': '每年',
}


def default_path():
    return os.path.join(GLib.get_user_data_dir(), 'desktop-widget', 'schedule.ics')


# ---------------------------------------------------------------------------
# Minimal ICS reading / writing (keeps unrelated properties and components)
# ---------------------------------------------------------------------------

def unfold(text):
    lines = text.replace('\r\n', '\n').replace('\r', '\n').split('\n')
    out = []
    for line in lines:
        if line[:1] in (' ', '\t') and out:
            out[-1] += line[1:]
        else:
            out.append(line)
    return out


def unescape_text(value):
    return (value.replace('\\n', '\n').replace('\\N', '\n')
            .replace('\\,', ',').replace('\\;', ';').replace('\\\\', '\\'))


def escape_text(value):
    return (value.replace('\\', '\\\\').replace('\n', '\\n')
            .replace(',', '\\,').replace(';', '\\;'))


def split_prop(line):
    if ':' not in line:
        return None
    head, value = line.split(':', 1)
    parts = head.split(';')
    params = {}
    for part in parts[1:]:
        if '=' in part:
            key, val = part.split('=', 1)
            params[key.upper()] = val
    return parts[0].upper(), params, value


def parse_dt_line(line):
    prop = split_prop(line)
    if not prop:
        return None, False
    _name, params, value = prop
    value = value.strip()
    if (params.get('VALUE', '').upper() == 'DATE' or
            re.fullmatch(r'\d{8}', value)):
        try:
            return datetime.datetime.strptime(value[:8], '%Y%m%d').date(), True
        except ValueError:
            return None, True
    match = re.match(r'^(\d{8})T(\d{6})', value)
    if not match:
        return None, False
    try:
        dt = datetime.datetime.strptime(match.group(1) + match.group(2),
                                        '%Y%m%d%H%M%S')
    except ValueError:
        return None, False
    return dt, False


def parse_event_block(block):
    summary = ''
    start = None
    end = None
    all_day = False
    uid = ''
    repeat = ''
    extra = []
    depth = 0
    for line in block:
        upper = line.strip().upper()
        if depth == 0:
            if upper.startswith('BEGIN:'):
                extra.append(line)
                depth = 1
                continue
            prop = split_prop(line)
            if not prop:
                extra.append(line)
                continue
            name, _params, value = prop
            if name == 'SUMMARY':
                summary = unescape_text(value)
            elif name == 'DTSTART':
                start, all_day = parse_dt_line(line)
            elif name == 'DTEND':
                end, _ = parse_dt_line(line)
            elif name == 'UID':
                uid = value.strip()
            elif name == 'RRULE':
                for part in value.split(';'):
                    if part.upper().startswith('FREQ='):
                        repeat = part.split('=', 1)[1].upper()
            else:
                extra.append(line)
        else:
            extra.append(line)
            if upper.startswith('BEGIN:'):
                depth += 1
            elif upper.startswith('END:'):
                depth -= 1

    if start is None:
        start = datetime.datetime.now().replace(microsecond=0)
    if all_day:
        if not isinstance(start, datetime.date) or isinstance(start, datetime.datetime):
            start = start.date()
        if not isinstance(end, datetime.date) or isinstance(end, datetime.datetime):
            end = start + datetime.timedelta(days=1)
        if end <= start:
            end = start + datetime.timedelta(days=1)
    else:
        if not isinstance(start, datetime.datetime):
            start = datetime.datetime.combine(start, datetime.time(9, 0))
        if not isinstance(end, datetime.datetime):
            end = start + datetime.timedelta(hours=1)
        if end <= start:
            end = start + datetime.timedelta(hours=1)
    if not uid:
        uid = f'{uuid.uuid4()}@desktop-widget'
    return {
        'uid': uid,
        'summary': summary,
        'start': start,
        'end': end,
        'all_day': all_day,
        'repeat': repeat,
        'extra': extra,
    }


def parse_ics(text):
    lines = unfold(text or '')
    events = []
    i = 0
    while i < len(lines):
        if lines[i].strip().upper() != 'BEGIN:VEVENT':
            i += 1
            continue
        depth = 1
        i += 1
        block = []
        while i < len(lines) and depth > 0:
            upper = lines[i].strip().upper()
            if upper.startswith('BEGIN:'):
                depth += 1
                block.append(lines[i])
            elif upper.startswith('END:'):
                depth -= 1
                if depth > 0:
                    block.append(lines[i])
            else:
                if depth > 0:
                    block.append(lines[i])
            i += 1
        events.append(parse_event_block(block))
    return events


def start_key(event):
    start = event['start']
    if isinstance(start, datetime.datetime):
        return start
    return datetime.datetime.combine(start, datetime.time())


def serialize_event(event, existing_lines=None):
    lines = ['BEGIN:VEVENT', f"UID:{event['uid']}"]
    start = event['start']
    end = event['end']
    if event['all_day']:
        if not isinstance(start, datetime.date) or isinstance(start, datetime.datetime):
            start = start.date()
        if not isinstance(end, datetime.date) or isinstance(end, datetime.datetime):
            end = start + datetime.timedelta(days=1)
        lines.append(f"DTSTART;VALUE=DATE:{start.strftime('%Y%m%d')}")
        if end > start:
            lines.append(f"DTEND;VALUE=DATE:{end.strftime('%Y%m%d')}")
    else:
        if not isinstance(start, datetime.datetime):
            start = datetime.datetime.combine(start, datetime.time(9, 0))
        if not isinstance(end, datetime.datetime):
            end = start + datetime.timedelta(hours=1)
        lines.append(f"DTSTART:{start.strftime('%Y%m%dT%H%M%S')}")
        lines.append(f"DTEND:{end.strftime('%Y%m%dT%H%M%S')}")
    if event.get('repeat'):
        lines.append(f"RRULE:FREQ={event['repeat']}")
    lines.append(f"SUMMARY:{escape_text(event.get('summary', ''))}")
    lines.extend(event.get('extra', []))
    lines.append('END:VEVENT')
    return lines


def write_ics(path, events):
    directory = os.path.dirname(path) or '.'
    os.makedirs(directory, exist_ok=True)
    existing = []
    try:
        with open(path, 'r', encoding='utf-8') as fh:
            existing = unfold(fh.read())
    except OSError:
        existing = []

    # Drop all existing VEVENT components, keeping VCALENDAR / VTIMEZONE / etc.
    kept = []
    i = 0
    while i < len(existing):
        if existing[i].strip().upper() == 'BEGIN:VEVENT':
            depth = 0
            while i < len(existing):
                upper = existing[i].strip().upper()
                if upper.startswith('BEGIN:'):
                    depth += 1
                elif upper.startswith('END:'):
                    depth -= 1
                    if depth == 0 and upper == 'END:VEVENT':
                        i += 1
                        break
                i += 1
            continue
        kept.append(existing[i])
        i += 1

    if not any(line.strip().upper() == 'BEGIN:VCALENDAR' for line in kept):
        kept = [
            'BEGIN:VCALENDAR',
            'VERSION:2.0',
            'PRODID:-//desktop-widget//schedule-editor//CN',
            'CALSCALE:GREGORIAN',
            'END:VCALENDAR',
        ]

    event_lines = []
    for event in sorted(events, key=start_key):
        event_lines.extend(serialize_event(event))

    end_idx = -1
    for idx in range(len(kept) - 1, -1, -1):
        if kept[idx].strip().upper() == 'END:VCALENDAR':
            end_idx = idx
            break
    if end_idx < 0:
        kept.extend(event_lines)
    else:
        kept = kept[:end_idx] + event_lines + kept[end_idx:]

    content = '\r\n'.join(kept) + '\r\n'
    tmp = path + '.tmp'
    with open(tmp, 'w', encoding='utf-8', newline='') as fh:
        fh.write(content)
    os.replace(tmp, path)


# ---------------------------------------------------------------------------
# GTK4 UI
# ---------------------------------------------------------------------------

def describe_event(event):
    start = event['start']
    end = event['end']
    if isinstance(start, datetime.datetime):
        date_text = f'{start.year}年{start.month}月{start.day}日'
    else:
        date_text = f'{start.year}年{start.month}月{start.day}日'
    if event['all_day']:
        days = (end - start).days if isinstance(start, datetime.date) else 1
        if days > 1:
            time_text = f'全天（{days} 天）'
        else:
            time_text = '全天'
    else:
        if not isinstance(start, datetime.datetime):
            start = datetime.datetime.combine(start, datetime.time(9, 0))
        if not isinstance(end, datetime.datetime):
            end = start + datetime.timedelta(hours=1)
        time_text = f"{start.strftime('%H:%M')}–{end.strftime('%H:%M')}"
    repeat = REPEAT_NAMES.get(event.get('repeat', ''), '')
    text = f'{date_text} {time_text}'
    if repeat:
        text += f' · {repeat}'
    return text


class EventDialog(Gtk.Window):
    def __init__(self, parent, event, on_save):
        super().__init__()
        self._event = event
        self._on_save = on_save
        self.set_modal(True)
        self.set_transient_for(parent)
        self.set_default_size(420, 430)
        self.set_resizable(False)

        header = Gtk.HeaderBar()
        header.set_title_widget(
            Gtk.Label(label='编辑日程' if event else '新建日程'))
        cancel_btn = Gtk.Button(label='取消')
        cancel_btn.connect('clicked', lambda *_: self.close())
        header.pack_start(cancel_btn)
        save_btn = Gtk.Button(label='保存')
        save_btn.add_css_class('suggested-action')
        save_btn.connect('clicked', lambda *_: self._save())
        header.pack_end(save_btn)
        self.set_titlebar(header)

        box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=12)
        box.set_margin_top(18)
        box.set_margin_bottom(18)
        box.set_margin_start(18)
        box.set_margin_end(18)
        self.set_child(box)

        def add_field(label_text, widget):
            label = Gtk.Label(label=label_text)
            label.set_xalign(0)
            label.add_css_class('caption-heading')
            box.append(label)
            box.append(widget)

        self._summary = Gtk.Entry()
        self._summary.set_placeholder_text('例如：团队例会')
        self._summary.set_text(event['summary'] if event else '')
        add_field('标题', self._summary)

        self._date = Gtk.Entry()
        self._date.set_placeholder_text('YYYY-MM-DD')
        if event:
            start = event['start']
            self._date.set_text(start.strftime('%Y-%m-%d'))
        else:
            self._date.set_text(datetime.date.today().strftime('%Y-%m-%d'))
        add_field('日期', self._date)

        self._all_day = Gtk.CheckButton(label='全天')
        self._all_day.set_active(bool(event and event['all_day']))
        box.append(self._all_day)

        times = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=12)
        self._start_time = Gtk.Entry()
        self._start_time.set_placeholder_text('HH:MM')
        self._end_time = Gtk.Entry()
        self._end_time.set_placeholder_text('HH:MM')
        if event and not event['all_day'] and isinstance(event['start'], datetime.datetime):
            self._start_time.set_text(event['start'].strftime('%H:%M'))
            self._end_time.set_text(event['end'].strftime('%H:%M'))
        else:
            now = datetime.datetime.now().replace(minute=0, second=0, microsecond=0)
            start_dt = now + datetime.timedelta(hours=1)
            end_dt = start_dt + datetime.timedelta(hours=1)
            self._start_time.set_text(start_dt.strftime('%H:%M'))
            self._end_time.set_text(end_dt.strftime('%H:%M'))
        for title, entry in (('开始时间', self._start_time), ('结束时间', self._end_time)):
            col = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=4)
            col.set_hexpand(True)
            label = Gtk.Label(label=title)
            label.set_xalign(0)
            label.add_css_class('caption-heading')
            col.append(label)
            col.append(entry)
            times.append(col)
        box.append(times)

        repeat_box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=4)
        repeat_label = Gtk.Label(label='重复')
        repeat_label.set_xalign(0)
        repeat_label.add_css_class('caption-heading')
        repeat_box.append(repeat_label)
        self._repeat = Gtk.DropDown.new_from_strings(REPEAT_LABELS)
        repeat = event.get('repeat', '') if event else ''
        self._repeat.set_selected(
            REPEAT_FREQS.index(repeat) if repeat in REPEAT_FREQS else 0)
        repeat_box.append(self._repeat)
        box.append(repeat_box)

        self._error = Gtk.Label()
        self._error.set_xalign(0)
        self._error.set_wrap(True)
        self._error.add_css_class('error')
        self._error.set_visible(False)
        box.append(self._error)

        self._all_day.connect('notify::active', lambda *_: self._sync_times())
        self._sync_times()
        self.connect('show', lambda *_: self._summary.grab_focus())

    def _sync_times(self):
        active = not self._all_day.get_active()
        self._start_time.set_sensitive(active)
        self._end_time.set_sensitive(active)

    def _show_error(self, message):
        self._error.set_text(message)
        self._error.set_visible(True)

    def _save(self):
        summary = self._summary.get_text().strip()
        if not summary:
            self._show_error('请填写日程标题。')
            return
        date_text = self._date.get_text().strip()
        try:
            date = datetime.datetime.strptime(date_text, '%Y-%m-%d').date()
        except ValueError:
            self._show_error('日期格式应为 YYYY-MM-DD，例如 2026-12-18。')
            return

        all_day = self._all_day.get_active()
        if all_day:
            start = date
            end = date + datetime.timedelta(days=1)
        else:
            try:
                start_time = datetime.datetime.strptime(
                    self._start_time.get_text().strip(), '%H:%M').time()
                end_time = datetime.datetime.strptime(
                    self._end_time.get_text().strip(), '%H:%M').time()
            except ValueError:
                self._show_error('时间格式应为 HH:MM，例如 09:00。')
                return
            start = datetime.datetime.combine(date, start_time)
            end = datetime.datetime.combine(date, end_time)
            if end <= start:
                self._show_error('结束时间必须晚于开始时间。')
                return

        repeat = REPEAT_FREQS[self._repeat.get_selected()]
        if self._event:
            saved = dict(self._event)
            saved['summary'] = summary
            saved['start'] = start
            saved['end'] = end
            saved['all_day'] = all_day
            saved['repeat'] = repeat
        else:
            saved = {
                'uid': f'{uuid.uuid4()}@desktop-widget',
                'summary': summary,
                'start': start,
                'end': end,
                'all_day': all_day,
                'repeat': repeat,
                'extra': [],
            }
        self._on_save(saved)
        self.close()


class EditorWindow(Adw.ApplicationWindow):
    def __init__(self, app, path):
        super().__init__(application=app)
        self._path = path
        self._events = []
        self._rows = []
        self.set_default_size(560, 620)
        self.set_title('日程管理')

        toolbar = Adw.ToolbarView()
        header = Adw.HeaderBar()
        header.set_title_widget(Adw.WindowTitle(title='日程管理'))
        new_btn = Gtk.Button(label='新建')
        new_btn.add_css_class('suggested-action')
        new_btn.set_tooltip_text('新建日程')
        new_btn.connect('clicked', lambda *_: self._open_dialog(None))
        header.pack_start(new_btn)
        toolbar.add_top_bar(header)
        self.set_content(toolbar)

        page = Adw.PreferencesPage()
        self._group = Adw.PreferencesGroup()
        self._group.set_title('本地日程')
        self._group.set_description(f'保存位置：{path}')
        page.add(self._group)
        toolbar.set_content(page)

        self._load()
        self._rebuild()

    def _load(self):
        try:
            with open(self._path, 'r', encoding='utf-8') as fh:
                self._events = parse_ics(fh.read())
        except OSError:
            self._events = []

    def _save_all(self):
        try:
            write_ics(self._path, self._events)
        except OSError as exc:
            error = Adw.MessageDialog(
                transient_for=self,
                heading='保存失败',
                body=f'无法写入日程文件：{exc}',
            )
            error.add_response('确定', 'ok')
            error.present()
            return False
        return True

    def _rebuild(self):
        for row in self._rows:
            try:
                self._group.remove(row)
            except Exception:
                pass
        self._rows = []

        events = sorted(self._events, key=start_key)
        if not events:
            row = Adw.ActionRow(
                title='还没有日程',
                subtitle='点击左上角“新建”添加第一条日程。')
            row.set_activatable(False)
            self._group.add(row)
            self._rows.append(row)
            return

        for event in events:
            row = Adw.ActionRow(
                title=event.get('summary') or '（无标题）',
                subtitle=describe_event(event))
            row.set_activatable(True)
            row.connect('activated', lambda _r, ev=event: self._open_dialog(ev))
            delete_btn = Gtk.Button.new_from_icon_name('user-trash-symbolic')
            delete_btn.set_valign(Gtk.Align.CENTER)
            delete_btn.set_tooltip_text('删除日程')
            delete_btn.add_css_class('flat')
            delete_btn.connect('clicked', lambda _b, ev=event: self._delete(ev))
            row.add_suffix(delete_btn)
            self._group.add(row)
            self._rows.append(row)

    def _open_dialog(self, event):
        dialog = EventDialog(self, event, self._on_dialog_save)
        dialog.present()

    def _on_dialog_save(self, event):
        for idx, old in enumerate(self._events):
            if old.get('uid') == event.get('uid'):
                self._events[idx] = event
                break
        else:
            self._events.append(event)
        if self._save_all():
            self._rebuild()

    def _delete(self, event):
        self._events = [e for e in self._events if e is not event]
        if self._save_all():
            self._rebuild()


class EditorApplication(Adw.Application):
    def __init__(self, path):
        super().__init__(application_id='local.desktopwidget.ScheduleEditor')
        self._path = path
        self._window = None
        self.connect('activate', self._on_activate)

    def _on_activate(self, _app):
        if self._window is None:
            self._window = EditorWindow(self, self._path)
        self._window.present()


def main():
    path = os.environ.get('DW_SCHEDULE_PATH') or default_path()
    path = os.path.expanduser(path)
    if not os.path.isabs(path):
        path = os.path.abspath(path)
    app = EditorApplication(path)
    return app.run(sys.argv)


if __name__ == '__main__':
    sys.exit(main())
