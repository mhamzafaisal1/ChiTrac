const { DateTime } = require('luxon');
const { SYSTEM_TIMEZONE } = require('./time');
const { getShiftTimeComponents } = require('./shiftTimeComponents');

// Half-open windows keep adjacent dates/shifts from counting a boundary twice.
function buildShiftScopedSessionWindows(shift, start, end, { excludeBreaks = false } = {}) {
  const components = getShiftTimeComponents(shift);
  const from = DateTime.fromJSDate(new Date(start), { zone: SYSTEM_TIMEZONE });
  const to = DateTime.fromJSDate(new Date(end), { zone: SYSTEM_TIMEZONE });
  if (!components || !from.isValid || !to.isValid || to <= from) return [];
  const days = shift.activeDays?.length ? shift.activeDays : [1, 2, 3, 4, 5, 6, 7];
  const overnight = components.endTime.hour * 60 + components.endTime.minute <=
    components.startTime.hour * 60 + components.startTime.minute;
  let day = from.startOf('day').minus({ days: overnight ? 1 : 0 });
  const windows = [];
  while (day < to) {
    if (days.includes(day.weekday)) {
      const shiftStart = day.set({ ...components.startTime, second: 0, millisecond: 0 });
      const shiftEnd = day.plus({ days: overnight ? 1 : 0 })
        .set({ ...components.endTime, second: 0, millisecond: 0 });
      const windowStart = DateTime.max(from, shiftStart);
      const windowEnd = DateTime.min(to, shiftEnd);
      if (windowEnd > windowStart) {
        const window = { start: windowStart.toJSDate(), end: windowEnd.toJSDate() };
        windows.push(...(excludeBreaks ? excludeScheduledBreaks(window, shift, day, shiftStart, overnight) : [window]));
      }
    }
    day = day.plus({ days: 1 });
  }
  return windows;
}

function excludeScheduledBreaks(window, shift, day, shiftStart, overnight) {
  const breaks = [...(shift.breaks || []), ...(shift.breakTimes || [])];
  const breakWindows = breaks.map((entry) => {
    const startTime = entry.startTime || entry.start || getShiftTimeComponents(entry)?.startTime;
    const endTime = entry.endTime || entry.end || getShiftTimeComponents(entry)?.endTime;
    const valid = (time) => Number.isInteger(time?.hour) && time.hour >= 0 && time.hour <= 23 &&
      Number.isInteger(time?.minute) && time.minute >= 0 && time.minute <= 59;
    if (!valid(startTime) || !valid(endTime)) return null;
    let start = day.set(startTime);
    if (overnight && start < shiftStart) start = start.plus({ days: 1 });
    let end = start.startOf('day').set(endTime);
    if (overnight && end < start) end = end.plus({ days: 1 });
    return end > start ? { start: start.toJSDate(), end: end.toJSDate() } : null;
  }).filter(Boolean);

  return breakWindows.reduce((remaining, excluded) => remaining.flatMap((portion) => {
    if (excluded.end <= portion.start || excluded.start >= portion.end) return [portion];
    return [
      portion.start < excluded.start ? { start: portion.start, end: excluded.start } : null,
      excluded.end < portion.end ? { start: excluded.end, end: portion.end } : null,
    ].filter(Boolean);
  }), [window]);
}

// Undefined keeps the existing wall-clock behavior for installations without a schedule.
function buildProductionSessionWindows(shifts, start, end) {
  if (!shifts.length) return undefined;
  // An unreadable configured shift must never turn the whole request into production time.
  const validShifts = shifts.filter(shift => shift?.timestamps?.start != null &&
    shift.timestamps.end != null && getShiftTimeComponents(shift));

  const windows = validShifts.flatMap((shift) =>
    buildShiftScopedSessionWindows(shift, start, end, { excludeBreaks: true })
  ).sort((a, b) => a.start - b.start);

  const merged = [];
  for (const window of windows) {
    const last = merged[merged.length - 1];
    if (!last || last.end < window.start) {
      merged.push(window);
    } else if (last.end < window.end) {
      last.end = window.end;
    }
  }
  return merged;
}

function durationInWindows(start, end, windows) {
  return windows.reduce((total, window) => total + Math.max(0,
    Math.min(+new Date(end), +window.end) - Math.max(+new Date(start), +window.start)), 0);
}

module.exports = { buildShiftScopedSessionWindows, buildProductionSessionWindows, durationInWindows };
