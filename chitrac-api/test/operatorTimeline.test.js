const test = require('node:test');
const assert = require('node:assert/strict');
const { buildOperatorTimelineFromSessions } = require('../utils/operatorFunctions');

// Wednesday in Chicago, with two adjacent shifts.
const at = time => new Date('2026-12-30T' + time + ':00-06:00');
const shift = (start, end) => ({ timestamps: { start: at(start), end: at(end) } });
const session = (start, end, code = 1, serial = 1) => ({
  operator: { id: 7, name: 'Sam Lee' }, machine: { serial },
  timestamps: { start: at(start), end: end && at(end) }, status: { code },
});
let sequence = 0;
function timeline(rows, shifts = [shift('06:00', '14:00'), shift('14:00', '22:00')], start = '00:00') {
  const config = { operatorSessionCollectionName: 'sessions', shiftCollectionName: 'shifts-' + sequence++ };
  const db = { collection: name => ({
    find() { return this; }, project() { return this; }, sort() { return this; },
    async toArray() { return name === 'sessions' ? rows : shifts; },
  }) };
  return buildOperatorTimelineFromSessions(db, config, 7, at(start), at('21:00'));
}

test('starts at the first attended shift across machines and clips a carried pause', async () => {
  const data = await timeline([session('00:00', '14:15', 0), session('01:00', '02:00', -1, 3),
    session('14:15', '16:00'), session('17:00', null, 1, 2)]);
  assert.equal(data.operator.name, 'Sam Lee');
  assert.deepEqual(data.range, { start: at('14:00'), end: at('21:00') });
  assert.equal(data.machines.length, 2);
  for (const machine of data.machines) assert.deepEqual(machine.sessions[0].start, at('14:00'));
  assert.equal(data.completedSessions[0].durationMs, 15 * 60000);
  assert.equal(data.currentSessions.length, 1);
});

test('keeps the gap before first work and respects the selected start', async () => {
  const rows = [session('06:15', '10:00'), session('14:30', null)];
  const data = await timeline(rows);
  assert.deepEqual(data.range.start, at('06:00'));
  assert.equal(data.machines[0].sessions[0].durationMs, 15 * 60000);
  assert.deepEqual((await timeline(rows, undefined, '08:00')).range.start, at('08:00'));
});

test('supports an overnight shift and preserves the requested day boundary', async () => {
  const night = { ...shift('22:00', '06:00'), activeDays: [2] };
  const data = await timeline([session('02:00', '03:00')], [night]);
  assert.deepEqual(data.range.start, at('00:00'));
});

test('falls back to actual activity without shifts and handles empty results', async () => {
  assert.deepEqual((await timeline([session('09:15', null)], [])).range.start, at('09:15'));
  assert.deepEqual((await timeline([])).machines, []);
  assert.deepEqual((await timeline([session('00:00', null, -1)])).machines, []);
});

test('a pause or fault starting during an attended shift keeps its scheduled start', async () => {
  for (const code of [0, 3]) {
    assert.deepEqual((await timeline([session('07:00', '07:30', code)])).range.start, at('06:00'));
  }
});

function overnight(code, end = '14:05') {
  const row = session('00:00', end, code);
  row.timestamps.start = new Date('2026-12-29T23:00:00-06:00');
  return row;
}

test('a previous-day fault or run cannot establish first-shift attendance on its own', async () => {
  for (const code of [1, 3]) {
    const data = await timeline([overnight(code), session('14:05', null)]);
    assert.deepEqual(data.range.start, at('14:00'));
    assert.equal(data.completedSessions[0].durationMs, 5 * 60000);
    assert.deepEqual((await timeline([overnight(code, null)])).machines, []);
  }
});

test('a session started on the previous day in a genuine night shift remains visible', async () => {
  const night = { ...shift('22:00', '06:00'), activeDays: [2] };
  const data = await timeline([overnight(1, '04:00')], [night]);
  assert.deepEqual(data.range.start, at('00:00'));
  assert.equal(data.completedSessions[0].durationMs, 4 * 3600000);
});

test('in-shift events establish attendance even if the session was opened yesterday', async () => {
  const row = overnight(1, null);
  row.counts = [{ timestamps: { create: at('14:00') } }];
  assert.deepEqual((await timeline([row])).range.start, at('14:00'));
  assert.deepEqual((await timeline([row], [])).range.start, at('14:00'));
  row.counts.push({ timestamps: { create: at('07:00') } });
  assert.deepEqual((await timeline([row])).range.start, at('06:00'));
});

test('custom ranges preserve faults and pauses from the same shift, and early starts trim to shift time', async () => {
  for (const code of [0, 3]) {
    const data = await timeline([session('07:30', '09:00', code)], undefined, '08:00');
    assert.deepEqual(data.range.start, at('08:00'));
    assert.equal(data.completedSessions[0].durationMs, 3600000);
  }
  assert.deepEqual((await timeline([session('05:45', '08:00')])).range.start, at('06:00'));
});
