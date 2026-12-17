import { test } from 'node:test';
import assert from 'node:assert/strict';
import { costruisciPosizioni } from '../src/core/btDiagnosiPosizioni.js';
import { sintetici, candeleFerme, ORA, INIZIO } from './helpers/diagnosiFinta.js';

const CAP = { initial_capital: 100_000, candele: [] };
const vicino = (a, b, tol) => assert.ok(Math.abs(a - b) <= tol, `${a} lontano da ${b}`);

test('le uscite parziali sono una entrata sola', () => {
  const base = { entry_time: INIZIO, entry_price: 100, entry_id: 'L', side: 1, drawdown: 2, commission: 0 };
  const { posizioni } = costruisciPosizioni([
    { ...base, exit_time: INIZIO + 2 * ORA, exit_price: 130, exit_label: 'TP2', qty: 1, pnl: 30, runup: 31 },
    { ...base, exit_time: INIZIO + ORA, exit_price: 110, exit_label: 'TP1', qty: 3, pnl: 30, runup: 36 },
  ], CAP);
  assert.equal(posizioni.length, 1);
  assert.equal(posizioni[0].pnl, 60);
  assert.equal(posizioni[0].qty, 4);
  assert.equal(posizioni[0].exit_label, 'TP2');
  assert.equal(posizioni[0].exit_time, INIZIO + 2 * ORA);
});

test('due entrate diverse nello stesso momento restano due', () => {
  const r = { entry_time: INIZIO, entry_price: 100, side: 1, exit_time: INIZIO + ORA, exit_price: 90, exit_label: 'SL', qty: 1, pnl: -10, runup: 0, drawdown: 10, commission: 0 };
  assert.equal(costruisciPosizioni([{ ...r, entry_id: 'A' }, { ...r, entry_id: 'B' }], CAP).posizioni.length, 2);
});

test('il rischio si deduce dalle perdite piene', () => {
  const { posizioni, unita } = costruisciPosizioni(sintetici({ rischio: 0.002 }), CAP);
  assert.equal(unita.kind, 'risk');
  vicino(unita.risk_pct, 0.002, 1e-4);
  vicino(posizioni.find((p) => p.pnl < 0).R, -1, 0.01);
});

test('il valore del punto non cambia gli R', () => {
  const uno = costruisciPosizioni(sintetici({ pv: 1 }), CAP);
  const cinquanta = costruisciPosizioni(sintetici({ pv: 50 }), CAP);
  vicino(cinquanta.unita.point_value, 50, 1e-6);
  uno.posizioni.forEach((p, i) => {
    vicino(p.R, cinquanta.posizioni[i].R, 1e-9);
    vicino(p.mfeR, cinquanta.posizioni[i].mfeR, 1e-9);
    vicino(p.d, cinquanta.posizioni[i].d, 1e-6);
  });
});

test('le commissioni nel profitto non spostano il valore del punto', () => {
  const righe = sintetici({ pv: 50 }).map((r) => ({ ...r, pnl: r.pnl - 40, commission: 40 }));
  vicino(costruisciPosizioni(righe, CAP).unita.point_value, 50, 1e-6);
});

test('quantita fissa: unita atr, niente NaN', () => {
  const { posizioni, unita } = costruisciPosizioni(sintetici({ qtyFissa: 2 }), { ...CAP, candele: candeleFerme(2000) });
  assert.equal(unita.kind, 'atr');
  for (const p of posizioni) {
    for (const k of ['d', 'R', 'mfeR', 'maeR']) assert.ok(Number.isFinite(p[k]), `${k} non finito`);
  }
  assert.doesNotMatch(JSON.stringify(unita), /NaN|Infinity/);
});

test('unita atr: un entrata prima delle candele resta senza R, non inventata', () => {
  const { posizioni } = costruisciPosizioni(sintetici({ qtyFissa: 2 }),
    { ...CAP, candele: candeleFerme(2000, { da: INIZIO + 100 * ORA }) });
  assert.equal(posizioni[0].R, null);
  assert.ok(Number.isFinite(posizioni.at(-1).R));
});

test('senza perdite piene o senza candele per l ATR: unita null', () => {
  assert.equal(costruisciPosizioni(sintetici({ quotaVinte: 1 }), CAP).unita.kind, null);
  assert.equal(costruisciPosizioni(sintetici({ qtyFissa: 2 }), CAP).unita.kind, null);
  assert.equal(costruisciPosizioni([], CAP).unita.kind, null);
});

test('il target tipico di una strategia a RR 3 e 3', () => {
  vicino(costruisciPosizioni(sintetici({ rr: 3 }), CAP).unita.typical_target, 3, 0.02);
});

test('l id dell entrata esce dall etichetta d uscita: SL_ENTRY_7 e SL', () => {
  const righe = sintetici({ n: 4 }).map((r, i) => ({ ...r, entry_id: `ENTRY_${i}`, exit_label: `SL_ENTRY_${i}` }));
  assert.deepEqual([...new Set(costruisciPosizioni(righe, CAP).posizioni.map((p) => p.exit_label))], ['SL']);
});

test('l uscita puo portare l id di un altra entrata, o essere l entrata opposta', () => {
  // TradingView chiude in ordine d'arrivo: l'uscita «BE_ENTRY_3» puo' chiudere l'entrata ENTRY_2.
  const righe = sintetici({ n: 4 }).map((r, i) => ({ ...r, entry_id: `ENTRY_${i}`, exit_label: i < 2 ? `BE_ENTRY_${3 - i}` : `ENTRY_${3 - i}` }));
  assert.deepEqual(costruisciPosizioni(righe, CAP).posizioni.map((p) => p.exit_label), ['BE', 'BE', 'Entrata opposta', 'Entrata opposta']);
});
