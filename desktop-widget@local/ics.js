// SPDX-License-Identifier: GPL-3.0-or-later
// Minimal iCalendar (RFC 5545) reader for the desktop widget.
// Handles VEVENT, DTSTART/DTEND, SUMMARY, EXDATE and basic RRULE
// (DAILY / WEEKLY with BYDAY / MONTHLY / YEARLY, INTERVAL, COUNT, UNTIL).

import GLib from 'gi://GLib';

const DAY = 86400;

function unescapeText(value) {
    return value
        .replace(/\\[nN]/g, '\n')
        .replace(/\\,/g, ',')
        .replace(/\\;/g, ';')
        .replace(/\\\\/g, '\\');
}

function splitProperty(line) {
    const colon = line.indexOf(':');
    if (colon < 0)
        return null;
    const head = line.slice(0, colon);
    const value = line.slice(colon + 1);
    const [name, ...rawParams] = head.split(';');
    const params = {};
    for (const raw of rawParams) {
        const eq = raw.indexOf('=');
        if (eq > 0)
            params[raw.slice(0, eq).toUpperCase()] = raw.slice(eq + 1);
    }
    return {name: name.toUpperCase(), params, value};
}

function parseDate(value, params) {
    const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/.exec(value.trim());
    if (!m)
        return null;
    const [, y, mo, d, hh = '0', mm = '0', ss = '0', z] = m;
    const allDay = (params.VALUE || '').toUpperCase() === 'DATE' || !m[4];
    let tz = GLib.TimeZone.new_local();
    if (z)
        tz = GLib.TimeZone.utc();
    else if (params.TZID) {
        const named = GLib.TimeZone.new_identifier(params.TZID);
        if (named)
            tz = named;
    }
    const dt = GLib.DateTime.new(tz, +y, +mo, +d, +hh, +mm, +ss);
    if (!dt)
        return null;
    return {date: new Date(dt.to_unix() * 1000), allDay};
}

function parseRrule(value) {
    const rule = {freq: null, interval: 1, count: 0, until: null, byday: []};
    for (const part of value.split(';')) {
        const eq = part.indexOf('=');
        if (eq < 0)
            continue;
        const key = part.slice(0, eq).toUpperCase();
        const val = part.slice(eq + 1);
        if (key === 'FREQ')
            rule.freq = val.toUpperCase();
        else if (key === 'INTERVAL')
            rule.interval = Math.max(1, parseInt(val, 10) || 1);
        else if (key === 'COUNT')
            rule.count = parseInt(val, 10) || 0;
        else if (key === 'UNTIL') {
            const parsed = parseDate(val, {});
            if (parsed)
                rule.until = parsed.date;
        } else if (key === 'BYDAY') {
            rule.byday = val.split(',').map(s => s.trim().slice(-2).toUpperCase());
        }
    }
    return rule;
}

const GLIB_DAY = {SU: 7, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6};

function occurrences(event, windowEnd) {
    const out = [];
    const rule = event.rrule;
    const duration = event.end - event.start;
    const limit = Math.floor(windowEnd.getTime() / 1000) + DAY;
    const untilSec = rule.until ? Math.floor(rule.until.getTime() / 1000) : 0;
    const exdates = event.exdates || new Set();

    const push = dt => {
        const sec = dt.to_unix();
        if (exdates.has(sec))
            return;
        out.push(new Date(sec * 1000));
    };

    let dt = GLib.DateTime.new_from_unix_local(Math.floor(event.start.getTime() / 1000));
    let iter = 0;
    let emitted = 0;

    if (rule.freq === 'WEEKLY' && rule.byday.length) {
        const glibDay = d => (d.get_day_of_week() === 7 ? 7 : d.get_day_of_week());
        let weekStart = dt.add_days(-(glibDay(dt) - 1));
        while (weekStart && weekStart.to_unix() <= limit && iter++ < 2000) {
            for (const code of rule.byday) {
                const target = weekStart.add_days((GLIB_DAY[code] || 1) - 1);
                if (!target || target.to_unix() < Math.floor(event.start.getTime() / 1000))
                    continue;
                if (untilSec && target.to_unix() > untilSec)
                    continue;
                emitted++;
                if (rule.count && emitted > rule.count)
                    return out;
                if (target.to_unix() * 1000 < windowEnd.getTime() + DAY * 1000)
                    push(target);
            }
            weekStart = weekStart.add_weeks(rule.interval);
        }
        return out;
    }

    while (dt && dt.to_unix() <= limit && iter++ < 4000) {
        if (!untilSec || dt.to_unix() <= untilSec) {
            emitted++;
            if (rule.count && emitted > rule.count)
                break;
            push(dt);
        }
        if (rule.freq === 'DAILY')
            dt = dt.add_days(rule.interval);
        else if (rule.freq === 'WEEKLY')
            dt = dt.add_weeks(rule.interval);
        else if (rule.freq === 'MONTHLY')
            dt = dt.add_months(rule.interval);
        else if (rule.freq === 'YEARLY')
            dt = dt.add_years(rule.interval);
        else
            break;
    }
    return out;
}

/**
 * Parse an iCalendar file and return events overlapping [windowStart, windowEnd].
 * Each event: {uid, summary, start: Date, end: Date, allDay: boolean}
 */
export function parseCalendar(text, windowStart, windowEnd) {
    const lines = [];
    for (const raw of text.split(/\r?\n/)) {
        if (/^[ \t]/.test(raw) && lines.length)
            lines[lines.length - 1] += raw.slice(1);
        else
            lines.push(raw);
    }

    const events = [];
    let current = null;

    for (const line of lines) {
        if (line === 'BEGIN:VEVENT') {
            current = {exdates: new Set()};
            continue;
        }
        if (line === 'END:VEVENT') {
            if (current && current.start) {
                const base = current;
                if (!base.end)
                    base.end = new Date(base.start.getTime() + (base.allDay ? DAY : 3600) * 1000);
                if (base.rrule && base.rrule.freq) {
                    for (const start of occurrences(base, windowEnd)) {
                        const end = new Date(start.getTime() + (base.end - base.start));
                        if (start < windowEnd && end > windowStart)
                            events.push({...base, start, end});
                    }
                } else if (base.start < windowEnd && base.end > windowStart) {
                    events.push(base);
                }
            }
            current = null;
            continue;
        }
        if (!current)
            continue;

        const prop = splitProperty(line);
        if (!prop)
            continue;

        switch (prop.name) {
        case 'SUMMARY':
            current.summary = unescapeText(prop.value);
            break;
        case 'DTSTART': {
            const parsed = parseDate(prop.value, prop.params);
            if (parsed) {
                current.start = parsed.date;
                current.allDay = parsed.allDay;
            }
            break;
        }
        case 'DTEND': {
            const parsed = parseDate(prop.value, prop.params);
            if (parsed)
                current.end = parsed.date;
            break;
        }
        case 'RRULE':
            current.rrule = parseRrule(prop.value);
            break;
        case 'EXDATE':
            for (const value of prop.value.split(',')) {
                const parsed = parseDate(value, prop.params);
                if (parsed)
                    current.exdates.add(Math.floor(parsed.date.getTime() / 1000));
            }
            break;
        case 'UID':
            current.uid = prop.value;
            break;
        }
    }

    for (const event of events) {
        if (!event.summary)
            event.summary = '(未命名日程)';
        if (!event.end)
            event.end = new Date(event.start.getTime() + (event.allDay ? DAY : 3600) * 1000);
        if (!event.end)
            event.end = new Date(event.start.getTime() + (event.allDay ? DAY : 3600) * 1000);
        delete event.exdates;
    }

    events.sort((a, b) => a.start - b.start);
    return events;
}

export function localMidnight(date = new Date()) {
    const d = new Date(date);
    d.setHours(0, 0, 0, 0);
    return d;
}

export function formatEvent(event, reference = new Date()) {
    const start = event.start;
    const today = localMidnight(reference);
    const tomorrow = new Date(today.getTime() + DAY * 1000);
    let day;
    if (start >= today && start < tomorrow)
        day = '今天';
    else if (start >= tomorrow && start < new Date(tomorrow.getTime() + DAY * 1000))
        day = '明天';
    else
        day = `${start.getMonth() + 1}/${start.getDate()}`;

    const time = event.allDay
        ? '全天'
        : `${String(start.getHours()).padStart(2, '0')}:${String(start.getMinutes()).padStart(2, '0')}`;
    return `${day} ${time}  ${event.summary}`;
}
