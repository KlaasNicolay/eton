import test from 'node:test';
import assert from 'node:assert/strict';
import { isAutoExport, parseAutoExport, mergeDays, mergeWorkouts } from '../src/health-parser.js';

// Het voorbeeld uit de uitleg van Health-Dashboard, met verzonnen waarden.
const EXAMPLE = { data: {
  metrics: [
    { name: 'step_count', units: 'count', data: [{ qty: 10411, date: '2026-12-20 00:00:00 +0100', source: 'Apple Watch|iPhone' }] },
    { name: 'sleep_analysis', units: 'hr', data: [{ sleepStart: '2026-12-20 22:53:47 +0100', sleepEnd: '2026-12-21 06:39:12 +0100', deep: 0.86, core: 4.3 }] },
  ],
  workouts: [{ name: 'Outdoor Run', start: '2026-12-20 10:00:00 +0100', end: '2026-12-20 10:45:30 +0100',
    activeEnergyBurned: { qty: 1840.96, units: 'kJ' }, distance: { qty: 5.2, units: 'mi' }, avgHeartRate: { qty: 148.6, units: 'bpm' } }],
} };
const metric = (name, units, data) => parseAutoExport({ data: { metrics: [{ name, units, data }] } });

test('het voorbeeld uit de uitleg, zonder slaap en hartslag', () => {
  assert.deepEqual(parseAutoExport(EXAMPLE), {
    weights: [],
    days: { '2026-12-20': { st: 10411 } },
    workouts: [{ id: 'a202612201000-Hardlopen', d: '2026-12-20', t: '10:00', type: 'Hardlopen', min: 46, kcal: 440, km: 8.37 }],
  });
});

test('gewicht in kg en pond; BMI en vetvrije massa tellen niet als gewicht', () => {
  assert.deepEqual(metric('weight_body_mass', 'kg', [{ qty: 82.3, date: '2026-12-20 00:00:00 +0100' }]).weights, [{ d: '2026-12-20', kg: 82.3 }]);
  assert.ok(Math.abs(metric('weight_body_mass', 'lb', [{ qty: 200, date: '2026-12-20 00:00:00 +0100' }]).weights[0].kg - 90.72) < 0.01);
  assert.deepEqual(metric('body_mass_index', 'count', [{ qty: 31, date: '2026-12-20 00:00:00 +0100' }]).weights, []);
  assert.deepEqual(metric('lean_body_mass', 'kg', [{ qty: 65, date: '2026-12-20 00:00:00 +0100' }]).weights, []);
});

test('losse wegingen staan op volgorde van tijd', () => {
  const out = metric('weight_body_mass', 'kg', [{ qty: 83, date: '2026-12-20 21:00:00 +0100' }, { qty: 82, date: '2026-12-20 07:00:00 +0100' }]);
  assert.deepEqual(out.weights.map(w => w.kg), [82, 83]);
});

test('energie in kJ wordt kcal', () => {
  assert.deepEqual(metric('active_energy', 'kJ', [{ qty: 2092, date: '2026-12-20 00:00:00 +0100' }]).days, { '2026-12-20': { kc: 500 } });
});

test('iPhone en Watch worden niet opgeteld', () => {
  const at = h => '2026-12-20 ' + h + ':00:00 +0100';
  const out = metric('step_count', 'count', [
    { qty: 3000, date: at('09'), source: 'iPhone' }, { qty: 2000, date: at('10'), source: 'iPhone' },
    { qty: 4000, date: at('09'), source: 'Watch' }, { qty: 2500, date: at('10'), source: 'Watch' }]);
  assert.deepEqual(out.days, { '2026-12-20': { st: 6500 } });
});

test('rommel geeft niets en geen fout', () => {
  const empty = { weights: [], days: {}, workouts: [] };
  assert.deepEqual(parseAutoExport({ data: { metrics: [null, { name: 'step_count' }, { name: 'step_count', data: [null, { qty: 'x', date: '2026-12-20' }, { qty: 5, date: '2026-13-45' }] }], workouts: [null, {}] } }), empty);
  assert.deepEqual(parseAutoExport(null), empty);
  assert.equal(isAutoExport({ data: { workouts: [] } }), true);
  assert.equal(isAutoExport({ gewicht: '2026-12-12;82,3' }), false);
});

test('twee keer hetzelfde bestand verandert niets', () => {
  const { days, workouts } = parseAutoExport(EXAMPLE);
  const d = mergeDays({}, days), w = mergeWorkouts([], workouts);
  assert.deepEqual(mergeDays(d, days), d);
  assert.deepEqual(mergeWorkouts(w, workouts), w);
});

test('samenvoegen: ontbrekend veld blijft, gewiste training verdwijnt, andere periode blijft', () => {
  assert.deepEqual(mergeDays({ '2026-12-20': { st: 100, kc: 50 } }, { '2026-12-20': { st: 200 } }), { '2026-12-20': { st: 200, kc: 50 } });
  const w = (id, d) => ({ id, d, t: '10:00' });
  assert.deepEqual(mergeWorkouts([w('oud', '2026-12-01'), w('weg', '2026-12-19')], [w('a', '2026-12-18'), w('b', '2026-12-20')]).map(x => x.id), ['oud', 'a', 'b']);
});
