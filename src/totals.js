// Dagtotalen voor het gezondheidsdashboard: alleen cijfers per dag, nooit wat er precies is gegeten.

const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const isDay = d => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d);
const r1 = v => Math.round(v * 10) / 10;

// Wegingen uit de app, aangevuld met wegingen van de iPhone die de app nog niet heeft overgenomen (nieuwer dan `hs`).
export function allWeights(profile, health) {
  const byDate = new Map();
  for (const w of profile?.weights || []) if (w && isDay(w.d) && num(w.kg)) byDate.set(w.d, w.kg);
  for (const w of health?.weights || []) if (w && isDay(w.d) && num(w.kg) && w.t > (profile?.hs || 0)) byDate.set(w.d, r1(w.kg));
  return [...byDate].map(([d, kg]) => ({ d, kg })).sort((a, b) => (a.d < b.d ? -1 : 1));
}

// Zelfde rekenregels als goals() in public/index.html; de test vergelijkt ze met elkaar.
// Zonder ingevuld profiel is er geen berekend doel en geeft dit null.
export function dayGoal(profile, kg) {
  const p = profile || {};
  let kcal = null;
  if (p.kcalMode === 'manual') kcal = Math.min(6000, Math.max(800, num(p.kcalManual) || 2000));
  else if ((p.sex === 'm' || p.sex === 'v') && p.age && p.height && kg) {
    const tdee = (10 * kg + 6.25 * p.height - 5 * p.age + (p.sex === 'm' ? 5 : -161)) * (p.activity || 1.375);
    const dir = !p.targetKg ? 0 : p.targetKg < kg - 0.2 ? -1 : p.targetKg > kg + 0.2 ? 1 : 0;
    const delta = p.age < 18 ? 0 : dir * (p.pace || 0.5) * 1100;
    kcal = Math.round(Math.max(tdee + delta, p.sex === 'm' ? 1500 : 1200) / 10) * 10;
  }
  if (!kcal) return null;
  const m = p.macros || { c: 45, p: 25, f: 30 };
  return { kcal, c: Math.round(kcal * m.c / 400), p: Math.round(kcal * m.p / 400), f: Math.round(kcal * m.f / 900) };
}

export function dayTotals(docs, profile, health, since) {
  const days = {};
  for (const doc of docs) {
    if (!doc || !isDay(doc.date) || doc.date < since) continue;
    const t = { kcal: 0, c: 0, p: 0, f: 0 };
    const entries = Array.isArray(doc.entries) ? doc.entries.filter(Boolean) : [];
    for (const e of entries) for (const k of Object.keys(t)) t[k] += num(e[k]) || 0;
    const water = num(doc.water) || 0;
    if (entries.length || water) days[doc.date] = { n: entries.length, kcal: Math.round(t.kcal), c: r1(t.c), p: r1(t.p), f: r1(t.f), water };
  }
  const weights = allWeights(profile, health);
  // Het doelgewicht gaat mee, zodat het dashboard en de coach hetzelfde doel aanhouden als deze app.
  const goal = dayGoal(profile, weights.at(-1)?.kg), kg = num(profile?.targetKg);
  return { days, weights: weights.filter(w => w.d >= since), goal: goal && kg > 0 ? { ...goal, kg } : goal };
}
