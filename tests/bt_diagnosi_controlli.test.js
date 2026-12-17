import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gara, intervallo, calcolaDiagnosi } from '../src/core/btDiagnosiControlli.js';
import { pos, vince, candeleFerme, ORA, GIORNO, INIZIO } from './helpers/diagnosiFinta.js';

const UNITA = { kind: 'risk', risk_pct: 0.002, dispersion: 0.03, point_value: 1, typical_target: 3 };
const PERIODO = { from_ms: INIZIO, to_ms: INIZIO + 4000 * GIORNO };
const fai = (posizioni, over = {}) => calcolaDiagnosi({ posizioni, unita: UNITA, candele: [], candele_tf: null, backtest_tf: '60', period: PERIODO, ...over });
const controllo = (out, key) => out.checks.find((c) => c.key === key);
const serie = (n, f) => Array.from({ length: n }, (_, i) => pos(i, f(i)));

const P = { side: 1, entry_price: 100 };
const c = (ore, o, h, l, cl) => [(INIZIO + ore * ORA) / 1000, o, h, l, cl];
const G = { dopo_ms: INIZIO, su: 1, giu: -1, unita: 10, max_candele: 100, fine_ms: INIZIO + GIORNO };

test('gara: nella stessa candela vince il livello sfavorevole', () => {
  assert.equal(gara([c(0, 100, 111, 89, 100)], P, G), 'giu');
  assert.equal(gara([c(0, 100, 111, 95, 110)], P, G), 'su');
  assert.equal(gara([c(0, 100, 105, 89, 90)], { ...P, side: -1 }, G), 'su');
});

test('gara: non guarda oltre fine_ms', () => {
  const candele = [c(0, 100, 104, 98, 103), c(30, 103, 120, 103, 119)];
  assert.deepEqual(gara(candele, P, G), { aperta: 0.3 });
  assert.equal(gara(candele, P, { ...G, fine_ms: INIZIO + 3 * GIORNO }), 'su');
});

test('gara: parte da dopo_ms, si ferma a max_candele, senza candele e null', () => {
  const candele = [c(0, 100, 111, 99, 100), c(1, 100, 101, 99, 100), c(2, 100, 101, 88, 90)];
  assert.equal(gara(candele, P, { ...G, dopo_ms: INIZIO + 1 }), 'giu');
  assert.deepEqual(gara(candele, P, { ...G, dopo_ms: INIZIO + 1, max_candele: 1 }), { aperta: 0 });
  assert.equal(gara(candele, P, { ...G, dopo_ms: INIZIO + 5 * ORA }), null);
});

const OPZ = { seme: 20261215, giri: 2000, livello: 0.95 };
test('intervallo: stesso seme, stesso risultato', () => {
  const valori = Array.from({ length: 300 }, (_, i) => ({ giorno: i % 60, v: (i % 7) - 3 }));
  const a = intervallo(valori, OPZ);
  assert.deepEqual(a, intervallo(valori, OPZ));
  assert.ok(a[0] < 0 && a[1] > -0.1 && a[0] < a[1]);
});

test('intervallo: i trade dello stesso giorno non valgono come prove indipendenti', () => {
  const valori = (perGiorno) => Array.from({ length: 400 }, (_, i) => ({ giorno: Math.floor(i / perGiorno), v: Math.floor(i / 20) % 2 ? 1 : -1 }));
  const largo = (ci) => ci[1] - ci[0];
  assert.ok(largo(intervallo(valori(20), OPZ)) > 2 * largo(intervallo(valori(1), OPZ)));
});

test('trade tutti nello stesso giorno: intervallo null, stato mai confirmed', () => {
  assert.equal(intervallo([{ giorno: 1, v: 1 }, { giorno: 1, v: 2 }], OPZ), null);
  const out = fai(serie(200, (i) => ({ entry_time: INIZIO + i * 60_000, R: -1 })));
  assert.equal(controllo(out, 'edge').ci, null);
  for (const k of out.checks) assert.notEqual(k.status, 'confirmed', k.key);
});

test('una strategia che perde: edge confirmed; una che guadagna netto: not_shown', () => {
  assert.equal(controllo(fai(serie(400, (i) => ({ R: vince(i, 0.2) ? 2 : -1 }))), 'edge').status, 'confirmed');
  const buona = controllo(fai(serie(400, (i) => ({ R: vince(i, 0.5) ? 3 : -1 }))), 'edge');
  assert.equal(buona.status, 'not_shown');
  assert.equal(buona.value, 1);
});

test('short a zero e long in guadagno: side confirmed', () => {
  // Lati e vincite su passi diversi, cosi' ogni lato ha la sua quota vera.
  const out = fai(serie(800, (i) => {
    const long = i % 2 === 0;
    return { side: long ? 1 : -1, R: vince(i >> 1, long ? 0.5 : 0.25) ? 3 : -1 };
  }));
  const s = controllo(out, 'side');
  assert.equal(s.status, 'confirmed');
  assert.equal(s.value, 1);
  assert.match(s.note, /short/i);
});

test('segno diverso nelle due meta: al massimo possible', () => {
  // Gli short perdono tanto nella prima meta' e vincono poco nella seconda.
  const out = fai(serie(1200, (i) => {
    const long = i % 2 === 0;
    const quota = long ? 0.45 : (i < 600 ? 0 : 0.48);
    return { side: long ? 1 : -1, R: vince(i >> 1, quota) ? 3 : -1 };
  }));
  const s = controllo(out, 'side');
  assert.ok(s.halves[0] > 0 && s.halves[1] < 0, JSON.stringify(s.halves));
  assert.equal(s.status, 'possible');
});

test('una direzione sola: side insufficient', () => {
  assert.equal(controllo(fai(serie(200, () => ({ side: 1 }))), 'side').status, 'insufficient');
});

// Dopo ogni stop il prezzo torna subito all'entrata e va al target: lo stop e' troppo stretto.
function rimbalzo(n) {
  const posizioni = [];
  const candele = candeleFerme(n * 24 + 72, { ampiezza: 2 });
  const da = candele[0][0] * 1000;
  for (let i = 0; i < n; i++) {
    const t = INIZIO + i * GIORNO;
    const R = vince(i, 0.45) ? 3 : -1;
    posizioni.push(pos(i, { entry_time: t, R }));
    const k = (t - da) / ORA;
    if (R < 0) {
      candele[k + 2] = [candele[k + 2][0], 29_950, 30_010, 29_945, 30_005];
      candele[k + 3] = [candele[k + 3][0], 30_005, 30_160, 30_000, 30_000];
    }
  }
  return { posizioni, candele };
}

test('il prezzo torna sempre dopo lo stop: stop_recovery e stop piu largo confirmed', () => {
  const { posizioni, candele } = rimbalzo(300);
  const out = fai(posizioni, { candele, candele_tf: '60' });
  assert.equal(controllo(out, 'stop_recovery').status, 'confirmed');
  assert.equal(controllo(out, 'stop_recovery').value, 1);
  // Tutte le perdite diventano +3R: ((300 × 3) / 1,5) / S − 1, con S = 135 × 3 − 165.
  assert.ok(Math.abs(controllo(out, 'wider_stop_150').value - (900 / 1.5 / 240 - 1)) < 1e-6);
  assert.equal(controllo(out, 'wider_stop_150').status, 'confirmed');
  assert.equal(controllo(out, 'wider_stop_150').ci, null);
});

test('candele piu larghe del backtest: i controlli sul dopo-uscita si fermano a possible', () => {
  const { posizioni, candele } = rimbalzo(300);
  const out = fai(posizioni, { candele, candele_tf: '60', backtest_tf: '15' });
  for (const k of ['stop_recovery', 'wider_stop_150', 'wider_stop_200']) assert.equal(controllo(out, k).status, 'possible', k);
});

test('strategia in perdita: lo stop piu largo non si giudica', () => {
  const { posizioni, candele } = rimbalzo(300);
  const out = fai(posizioni.map((p) => (p.R > 0 ? { ...p, R: 0.5 } : p)), { candele, candele_tf: '60' });
  assert.equal(controllo(out, 'wider_stop_150').status, 'insufficient');
});

test('uscite in pari che poi vanno al target: exit_giveback confirmed contro il caso', () => {
  const { candele } = rimbalzo(300);
  const posizioni = serie(300, (i) => ({ entry_time: INIZIO + i * GIORNO, R: 0, mfeR: 1, exit_price: 30_000 }));
  const da = candele[0][0] * 1000;
  for (const p of posizioni) {
    const k = (p.entry_time - da) / ORA + 2;
    candele[k] = [candele[k][0], 30_000, 30_160, 30_000, 30_000];
  }
  const g = controllo(fai(posizioni, { candele, candele_tf: '60' }), 'exit_giveback');
  assert.equal(g.baseline, 0.25);
  assert.equal(g.value, 1);
  assert.equal(g.status, 'confirmed');
});

test('entrate che vanno subito contro: never_in_profit confirmed', () => {
  const out = fai(serie(400, (i) => (vince(i, 0.5) ? { R: 3 } : { R: -1, mfeR: 0.1 })));
  const n = controllo(out, 'never_in_profit');
  assert.equal(n.value, 0.5);
  assert.equal(n.status, 'confirmed');
});

test('meno di 30 casi: insufficient', () => {
  for (const k of fai(serie(29, () => ({})), { candele: candeleFerme(400), candele_tf: '60' }).checks) assert.equal(k.status, 'insufficient', k.key);
});

test('una sola ora in perdita per caso, fra 8: hour resta not_shown', () => {
  const ore = (quotaCattiva) => serie(800, (i) => {
    const h = i % 8;
    const g = Math.floor(i / 8);
    return { entry_time: INIZIO + g * GIORNO + h * ORA, R: vince(g, h === 3 ? quotaCattiva : 0.5) ? 1 : -1 };
  });
  const lieve = controllo(fai(ore(0.45)), 'hour');
  assert.equal(lieve.status, 'not_shown');
  assert.ok(lieve.value < 0);
  const netta = controllo(fai(ore(0.1)), 'hour');
  assert.equal(netta.status, 'confirmed');
  assert.match(netta.note, /3/);
});

test('senza candele i controlli sul dopo-uscita sono insufficient e gli altri ci sono', () => {
  const out = fai(serie(400, (i) => ({ side: i % 2 ? 1 : -1, R: vince(i >> 1, 0.2) ? 2 : -1 })));
  for (const k of ['stop_recovery', 'wider_stop_150', 'wider_stop_200', 'exit_giveback']) assert.equal(controllo(out, k).status, 'insufficient', k);
  assert.equal(controllo(out, 'edge').status, 'confirmed');
});

test('dieci controlli, nessuno sui costi, sei tabelle, niente NaN', () => {
  const out = fai(serie(400, (i) => ({ side: i % 2 ? 1 : -1, d: 30 + (i % 50), R: vince(i, 0.4) ? 2 : -1 })));
  assert.deepEqual(out.checks.map((k) => k.key), ['edge', 'never_in_profit', 'stop_recovery', 'wider_stop_150', 'wider_stop_200', 'exit_giveback', 'side', 'weekday', 'hour', 'stop_width']);
  assert.deepEqual(out.tables.map((t) => t.key), ['exits', 'years', 'side', 'weekday', 'hour', 'stop_width']);
  for (const t of out.tables) assert.equal(t.rows.reduce((s, r) => s + r.n, 0), 400, t.key);
  for (const t of out.tables) assert.ok(t.rows.length <= 30);
  const numeri = [];
  JSON.stringify(out, (k, v) => { if (typeof v === 'number') numeri.push(v); return v; });
  assert.ok(numeri.length > 50 && numeri.every(Number.isFinite));
});

test('senza unita di rischio tutti i controlli sono insufficient', () => {
  const senza = serie(200, () => ({ R: null, d: null, mfeR: null, maeR: null }));
  const out = fai(senza, { unita: { kind: null, risk_pct: null, dispersion: null, point_value: null, typical_target: null } });
  for (const k of out.checks) assert.equal(k.status, 'insufficient', k.key);
});

test('uscite numerate una per una: si contano insieme, TP1 e TP2 restano distinti', () => {
  const out = fai(serie(400, (i) => ({ exit_label: i % 4 === 0 ? `ENTRY_${i}` : i % 2 ? 'TP1' : 'TP2' })));
  assert.deepEqual(out.tables.find((t) => t.key === 'exits').rows.map((r) => [r.label, r.n]), [['TP1', 200], ['ENTRY', 100], ['TP2', 100]]);
});
