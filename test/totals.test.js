import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { allWeights, dayGoal, dayTotals } from '../src/totals.js';

// De rekenregels van de app zelf, rechtstreeks uit de pagina gehaald.
const page = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const source = page.slice(page.indexOf('const currentWeight = '), page.indexOf('function logWeight('));
const appGoal = profile => new Function('S', source + '; return goals();')({ profile });

const base = { sex: 'm', age: 40, height: 182, activity: 1.55, targetKg: 78, pace: 0.5, kcalMode: 'auto', kcalManual: 2000, macros: { c: 40, p: 30, f: 30 }, weights: [{ d: '2026-12-01', kg: 83.4 }] };

test('het doel is hetzelfde als in de app', () => {
  for (const change of [{}, { sex: 'v' }, { targetKg: 90 }, { targetKg: 83.5 }, { targetKg: null }, { age: 16 }, { pace: 0.75, activity: 1.2, sex: 'v', height: 150 }, { kcalMode: 'manual', kcalManual: 2350 }]) {
    const p = { ...base, ...change }, app = appGoal(p), got = dayGoal(p, 83.4);
    assert.deepEqual(got, { kcal: app.kcal, c: Math.round(app.c), p: Math.round(app.p), f: Math.round(app.f) }, JSON.stringify(change));
  }
  assert.equal(dayGoal({ ...base, height: null }, 83.4), null);
  assert.equal(dayGoal(null, null), null);
});

test('dagtotalen bevatten alleen cijfers', () => {
  const entry = { id: 'a', meal: 'lunch', name: 'Geheime taart', qty: '1 punt', kcal: 400, c: 50.25, p: 5, f: 20, t: 1 };
  const out = dayTotals([
    { date: '2026-12-01', entries: [entry], water: 1 },
    { date: '2026-12-24', entries: [entry, { ...entry, kcal: 100.4, c: 1 }], water: 6 },
    { date: '2026-12-25', entries: [], water: 0 }, { date: '2026-12-26', entries: [], water: 2 }, null,
  ], base, null, '2026-12-10');
  assert.deepEqual(out.days, { '2026-12-24': { n: 2, kcal: 500, c: 51.3, p: 10, f: 40, water: 6 }, '2026-12-26': { n: 0, kcal: 0, c: 0, p: 0, f: 0, water: 2 } });
  assert.deepEqual(out.weights, []);
  assert.equal(out.goal.kcal, appGoal(base).kcal);
  assert.equal(out.goal.kg, 78);
  assert.ok(!('kg' in dayTotals([], { ...base, targetKg: null }, null, '2026-12-10').goal));
  assert.ok(!JSON.stringify(out).includes('taart'));
});

test('nieuwe wegingen van de iPhone tellen mee, gewiste niet', () => {
  const health = { weights: [{ d: '2026-11-30', kg: 84, t: 5 }, { d: '2026-12-02', kg: 83.14, t: 20 }] };
  assert.deepEqual(allWeights({ ...base, hs: 10 }, health), [{ d: '2026-12-01', kg: 83.4 }, { d: '2026-12-02', kg: 83.1 }]);
});
