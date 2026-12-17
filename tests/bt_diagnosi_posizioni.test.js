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

test('uno stop pieno scritto su due righe definisce il rischio come uno su una riga', () => {
  // Strategia con TP1 e TP2: ogni stop chiude due ordini insieme. Piu' qualche chiusura piccola a segnale.
  const righe = sintetici({ n: 300 }).flatMap((r, i) => {
    if (r.pnl >= 0) return [r];
    if (i % 10 === 1) return [{ ...r, pnl: r.pnl * 0.3, exit_price: r.entry_price + (r.exit_price - r.entry_price) * 0.3 }];
    const meta = { ...r, qty: r.qty / 2, pnl: r.pnl / 2, runup: r.runup / 2, drawdown: r.drawdown / 2 };
    return [meta, { ...meta, exit_label: 'SL2' }];
  });
  const { posizioni, unita } = costruisciPosizioni(righe, CAP);
  assert.equal(unita.kind, 'risk');
  vicino(unita.risk_pct, 0.002, 1e-4);
  vicino(posizioni.find((p) => p.pnl < 0 && p.exit_label === 'SL2').R, -1, 0.03);
});

test('meno di dieci perdite piene non bastano a dedurre il rischio', () => {
  assert.equal(costruisciPosizioni(sintetici({ n: 12, quotaVinte: 0.5 }), CAP).unita.kind, null);
});

test('valore del punto che cambia nel tempo (altra valuta): la distanza dello stop resta giusta', () => {
  let capitale = 100_000;
  const righe = Array.from({ length: 600 }, (_, i) => {
    const prezzo = 105 + (55 * i) / 600;
    const side = i % 2 ? 1 : -1;
    const r = i % 10 < 3 ? 3 : -1;
    const qty = (capitale * 0.002) / (0.3 / prezzo);
    const pnl = (r * 0.3 * qty) / prezzo;
    capitale += pnl;
    const entry_time = INIZIO + i * 6 * ORA;
    return { entry_time, entry_price: prezzo, entry_id: 'E', side, exit_time: entry_time + ORA, exit_price: prezzo + side * r * 0.3, exit_label: 'x', qty, pnl, runup: 0, drawdown: 0, commission: 0 };
  });
  const { posizioni } = costruisciPosizioni(righe, CAP);
  vicino(posizioni[0].d, 0.3, 0.01);
  vicino(posizioni.at(-1).d, 0.3, 0.01);
});

test('unita atr: conta solo una candela gia finita all entrata', () => {
  // Candele da 4 ore, entrata due ore dopo l'inizio di una candela enorme: quella non si guarda.
  const candele = candeleFerme(200).map(([t, ...x], i) => [(INIZIO - 400 * ORA) / 1000 + i * 4 * 3600, ...x]);
  const righe = sintetici({ qtyFissa: 2 }).map((r, i) => ({ ...r, entry_time: r.entry_time + 2 * ORA, exit_time: r.exit_time + 2 * ORA }));
  const k = candele.findIndex((x) => x[0] * 1000 === INIZIO);
  assert.ok(k > 0);
  const base = costruisciPosizioni(righe, { ...CAP, candele, candela_ms: 4 * ORA }).posizioni[0].d;
  const enorme = candele.map((x, i) => (i === k ? [x[0], x[1], 40_000, 20_000, x[4]] : x));
  const con = costruisciPosizioni(righe, { ...CAP, candele: enorme, candela_ms: 4 * ORA });
  // Cambia la scala comune, non la candela letta: il rapporto fra la prima e una senza ATR gonfio resta minore.
  assert.ok(con.posizioni[0].d < con.posizioni[3].d, `${base} ${con.posizioni[0].d}`);
});
