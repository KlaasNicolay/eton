// Leest de JSON van de iPhone-app Health Auto Export en voegt die samen met wat er al is.
// Overgenomen uit Health-Dashboard, met alleen wat Eton gebruikt: gewicht, stappen, actieve
// energie, rustverbruik, beweegminuten, slaap en trainingen. Hartslag, HRV en de andere
// metingen slaan we bewust niet op.
//
// Datums komen letterlijk uit de tekst in het bestand, zodat een server in een andere
// tijdzone geen dagen verschuift.

const isDay = d => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
  if (!m) return false;
  const t = new Date(Date.UTC(+m[1], m[2] - 1, +m[3]));
  return t.getUTCMonth() === m[2] - 1 && t.getUTCDate() === +m[3];
};
const num = v => { const n = parseFloat(String(v).replace(',', '.')); return Number.isFinite(n) ? n : null; };
const kcalOf = (v, unit) => /^kj$/i.test(unit || '') ? v / 4.184 : v;
const kmOf = (v, unit) => unit === 'mi' ? v * 1.609344 : unit === 'm' ? v / 1000 : unit === 'yd' ? v * 0.0009144 : v;
const KG_PER = { lb: 0.45359237, lbs: 0.45359237, st: 6.35029318, g: 0.001 };

// "2026-12-20 10:00:00 +0100" naar milliseconden.
function timeOf(s) {
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2})?)\s*([+-]\d{2}):?(\d{2})/.exec(s);
  return Date.parse(m ? m[1] + 'T' + m[2] + m[3] + ':' + m[4] : s.replace(' ', 'T'));
}

const TYPES = [[/functi/i, 'Functionele krachttraining'], [/kracht|strength|weight/i, 'Krachttraining'], [/high.?intensity|hiit|interval/i, 'HIIT'], [/rennen|hardlop|run/i, 'Hardlopen'], [/wandel|walk/i, 'Wandelen'], [/fiets|cycl|bik/i, 'Fietsen'], [/zwem|swim/i, 'Zwemmen'], [/hik|trektocht/i, 'Hiken'], [/roei|row/i, 'Roeien'], [/core|romp/i, 'Core'], [/mobiliteit|flexib|stretch|rekken/i, 'Mobiliteit'], [/cool/i, 'Cooling-down'], [/yoga/i, 'Yoga'], [/pilates/i, 'Pilates'], [/ellipt|crosstrainer/i, 'Crosstrainer'], [/voetbal|soccer|football/i, 'Voetbal'], [/tennis/i, 'Tennis'], [/dans|danc/i, 'Dansen'], [/trap|stair/i, 'Traplopen'], [/boks|box/i, 'Boksen'], [/klim|climb/i, 'Klimmen'], [/mind/i, 'Mind en body'], [/cross/i, 'Crosstraining'], [/cardio/i, 'Cardio'], [/^(other|overig|anders)$/i, 'Overig']];
const typeOf = n => {
  const name = String(n || '').trim();
  for (const [re, nl] of TYPES) if (re.test(name)) return nl;
  return name.slice(0, 40) || 'Training';
};

// Veld per dag: st = stappen, kc = actieve kcal, bk = rustverbruik in kcal, ex = beweegminuten.
const METRICS = [[/^(basal|resting)_energy(_burned)?$/, 'bk'], [/^(step_count|steps)$/, 'st'], [/^active_energy(_burned)?$/, 'kc'], [/exercise_time/, 'ex']];
// Precies deze namen: body_mass_index (BMI) en lean_body_mass zijn geen gewicht.
const WEIGHT = /^(weight_body_mass|body_mass|weight)$/;

export const isAutoExport = body => {
  const data = body && typeof body === 'object' && body.data;
  return !!data && typeof data === 'object' && (Array.isArray(data.metrics) || Array.isArray(data.workouts));
};

// Slaap in minuten per nacht: { sl, bs, be }. Een nacht hoort bij de dag waarop je wakker wordt.
// Nachten waarvan alleen de tijd in bed bekend is, laten we weg: dat is geen slaap.
const nextDay = d => new Date(Date.parse(d + 'T00:00:00Z') + 864e5).toISOString().slice(0, 10);
function parseSleep(points, units) {
  const perUnit = units === 'min' ? 1 : units === 's' ? 1 / 60 : 60;
  const nights = {}, phases = {};
  for (const p of points) {
    if (!p) continue;
    if (p.value != null && (p.startDate || p.endDate)) {      // niet samengevat: één regel per slaapfase
      const from = String(p.startDate || ''), to = String(p.endDate || '');
      const phase = String(p.value).toLowerCase().replace(/[^a-z]/g, '');
      if (!isDay(from.slice(0, 10)) || !/^(asleep|unspecified|core|rem|deep)$/.test(phase)) continue;
      const min = (timeOf(to) - timeOf(from)) / 60000;
      if (!(min > 0) || min > 1440) continue;
      const d = parseInt(from.slice(11, 13), 10) >= 18 ? nextDay(from.slice(0, 10)) : from.slice(0, 10);
      const source = (phases[d] ||= {})[String(p.source || '?')] ||= { staged: 0, total: 0, from, to };
      source.total += min;
      if (/core|rem|deep/.test(phase)) source.staged += min;
      if (timeOf(from) < timeOf(source.from)) source.from = from;
      if (timeOf(to) > timeOf(source.to)) source.to = to;
      continue;
    }
    const from = String(p.sleepStart || ''), to = String(p.sleepEnd || '');
    const d = isDay(to.slice(0, 10)) ? to.slice(0, 10) : String(p.date || '').slice(0, 10);
    const hours = k => num(p[k]) || 0;
    const total = (hours('totalSleep') || hours('core') + hours('deep') + hours('rem') + hours('asleep')) * perUnit;
    if (isDay(d) && total > 0) nights[d] = { total, from, to };
  }
  // Eén bron per nacht: die met de meeste slaapfases, anders de langste.
  for (const [d, sources] of Object.entries(phases)) {
    nights[d] = Object.values(sources).sort((a, b) => b.staged - a.staged || b.total - a.total)[0];
  }
  return Object.fromEntries(Object.entries(nights).map(([d, n]) => {
    const night = { sl: Math.round(n.total) };
    if (n.from.length >= 16) night.bs = n.from.slice(11, 16);
    if (n.to.length >= 16) night.be = n.to.slice(11, 16);
    return [d, night];
  }));
}

// Geeft { weights: [{ d, kg }], days: { datum: { st, kc, bk, ex, sl, bs, be } }, workouts: [...] }.
export function parseAutoExport(body) {
  const data = (body && body.data) || {};
  const days = {}, workouts = {}, weighed = [];

  for (const m of Array.isArray(data.metrics) ? data.metrics : []) {
    if (!m || !Array.isArray(m.data)) continue;
    const name = String(m.name || '').toLowerCase().trim().replace(/[\s-]+/g, '_');
    const units = String(m.units || '').toLowerCase();
    if (name === 'sleep_analysis') {
      for (const [d, night] of Object.entries(parseSleep(m.data, units))) Object.assign(days[d] ||= {}, night);
      continue;
    }
    const points = m.data.filter(p => p && isDay(String(p.date || '').slice(0, 10)));
    if (WEIGHT.test(name)) {
      for (const p of points) {
        const v = num(p.qty);
        if (v != null) weighed.push({ at: String(p.date), kg: v * (KG_PER[units] || 1) });
      }
      continue;
    }
    const def = METRICS.find(x => x[0].test(name));
    if (!def) continue;
    // Per dag en per bron optellen; daarna telt de bron met de hoogste som, zodat iPhone en
    // Apple Watch niet bij elkaar komen. "Watch|iPhone" is door de app zelf al samengevoegd.
    const merged = points.some(p => String(p.source || '').includes('|'));
    const sums = {};
    for (const p of points) {
      const v = num(p.qty);
      if (v == null) continue;
      const bySource = sums[p.date.slice(0, 10)] ||= new Map();
      const source = merged ? 'all' : String(p.source || 'all');
      bySource.set(source, (bySource.get(source) || 0) + (def[1] === 'kc' || def[1] === 'bk' ? kcalOf(v, units) : v));
    }
    for (const [d, bySource] of Object.entries(sums)) {
      const v = Math.round(Math.max(...bySource.values()));
      if (v > 0) (days[d] ||= {})[def[1]] = v;
    }
  }

  const one = v => Array.isArray(v)
    ? { qty: v.reduce((s, x) => s + (num(x && x.qty) || 0), 0), units: v[0] && v[0].units }
    : v && typeof v === 'object' ? { qty: num(v.qty) || 0, units: v.units } : { qty: num(v) || 0, units: '' };
  for (const w of Array.isArray(data.workouts) ? data.workouts : []) {
    if (!w) continue;
    const start = String(w.start || ''), d = start.slice(0, 10), t = start.slice(11, 16);
    if (!isDay(d) || !/^\d{2}:\d{2}$/.test(t)) continue;
    let min = (timeOf(String(w.end || '')) - timeOf(start)) / 60000;
    if (!(min > 0)) min = (num(w.duration) || 0) / 60;
    if (!(min > 0)) continue;
    const type = typeOf(w.name);
    const o = { id: 'a' + d.replace(/-/g, '') + t.replace(':', '') + '-' + type.replace(/[^A-Za-z0-9]/g, ''), d, t, type, min: Math.round(min) };
    const energy = one(w.activeEnergyBurned ?? w.activeEnergy), kcal = kcalOf(energy.qty, energy.units);
    if (kcal > 0) o.kcal = Math.round(kcal);
    let dist = one(w.distance);
    if (!(dist.qty > 0)) dist = one(w.walkingAndRunningDistance ?? w.cyclingDistance ?? w.swimDistance);
    const km = kmOf(dist.qty, dist.units);
    if (km > 0) o.km = Math.round(km * 100) / 100;
    workouts[o.id] = o;
  }

  // Op tijd, zodat de eerste weging van een dag vooraan staat.
  weighed.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  return { weights: weighed.map(w => ({ d: w.at.slice(0, 10), kg: w.kg })), days, workouts: Object.values(workouts) };
}

export const KEEP_DAYS = 1100;      // ruim drie jaar, zodat ook een ingehaalde geschiedenis past
const KEEP_WORKOUTS = 1500;

// Per veld wint de nieuwe waarde; een veld dat in het nieuwe bestand ontbreekt, blijft staan.
// Een nacht wordt altijd als geheel vervangen, zodat twee metingen niet mengen.
export function mergeDays(old = {}, fresh = {}) {
  const all = { ...old };
  for (const [d, day] of Object.entries(fresh)) {
    const prev = { ...all[d] };
    if (day.sl != null) for (const k of ['sl', 'bs', 'be']) delete prev[k];
    all[d] = { ...prev, ...day };
  }
  return Object.fromEntries(Object.keys(all).sort().slice(-KEEP_DAYS).map(d => [d, all[d]]));
}
// Trainingen worden vervangen binnen de periode van het bestand. Zo verdwijnt een training
// die in Apple Health is gewist.
export function mergeWorkouts(old = [], fresh = []) {
  if (!fresh.length) return old;
  const dates = fresh.map(w => w.d).sort(), from = dates[0], to = dates[dates.length - 1];
  return [...old.filter(w => w.d < from || w.d > to), ...fresh]
    .sort((a, b) => (a.d + a.t < b.d + b.t ? -1 : 1)).slice(-KEEP_WORKOUTS);
}
