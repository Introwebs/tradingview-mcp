import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diagnostica } from '../src/core/btDiagnosi.js';
import { leggiTradeDelPeriodo, leggiCandele } from '../src/core/btDiagnosiDati.js';
import { sintetici, INIZIO, GIORNO } from './helpers/diagnosiFinta.js';

const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
const FINE = INIZIO + 120 * GIORNO;                    // giorno dopo l'ultimo del periodo

/** Le righe sintetiche nella forma di TradingView, letta dal vivo il 15/12/2026. */
const comeTV = (righe, aperto = null) => {
  let cum = 0;
  const trades = righe.map((r, i) => {
    cum += r.pnl;
    return {
      entry: { id: r.entry_id, price: r.entry_price, time: r.entry_time, type: r.side > 0 ? 'le' : 'se', barIndex: i },
      exit: { id: r.exit_label, price: r.exit_price, time: r.exit_time, type: r.side > 0 ? 'lx' : 'sx', barIndex: i + 1 },
      profit: { value: r.pnl, percentValue: 0 }, cumulativeProfit: { value: cum, percentValue: 0 },
      runup: { value: r.runup, percentValue: 0 }, drawdown: { value: r.drawdown, percentValue: 0 },
      quantity: r.qty, tradeNumber: i + 1, commission: r.commission,
    };
  });
  if (aperto !== null) trades.push({ ...trades.at(-1), isOpen: true, profit: { value: aperto, percentValue: 0 }, cumulativeProfit: { value: cum + aperto, percentValue: 0 } });
  return { performance: { all: { totalTrades: righe.length, netProfit: cum, totalProfit: cum + (aperto ?? 0) } }, trades, settings: {} };
};

/**
 * Una TradingView finta che ESEGUE le espressioni: cosi' si prova il codice che gira nella pagina,
 * non solo chi lo chiama. `storia[tf]` = da quando TradingView ha candele su quel timeframe.
 */
function pagina({ report, deep = true, stato = 2, tf = '60', storia = {}, fineStoria = FINE + 60 * GIORNO }) {
  const modello = { _isDeepBacktesting: deep, _deepBacktestingManager: {
    _requestId: 3, _statusDeepBacktesting: { value: () => ({ type: stato }) }, _reportDataDeepBacktesting: { value: () => report } } };
  const pannello = { __reactFiberX: { memoizedState: { memoizedState: modello, next: null }, return: null }, querySelectorAll: () => [] };
  const MIN = { 15: 15, 30: 30, 60: 60, 240: 240, D: 1440 };
  const s = { tf, caricate: 300, tfVisti: [], uscite: [] };
  const tutte = () => {
    const passo = MIN[s.tf] * 60_000;
    const da = storia[s.tf] ?? INIZIO - 60 * GIORNO;
    return { passo, n: Math.floor((fineStoria - da) / passo), da };
  };
  const bars = () => {
    const { passo, n, da } = tutte();
    const k = Math.min(s.caricate, n);
    return { size: () => k, firstIndex: () => n - k, lastIndex: () => n - 1, valueAt: (i) => [(da + i * passo) / 1000, 30_000, 30_020, 29_980, 30_000, 1] };
  };
  const serie = {
    bars, isLoading: () => false, requestMoreDataAvailable: () => s.caricate < tutte().n,
    requestMoreData: (q) => { s.caricate += q; },
  };
  const window = { TradingViewApi: { _activeChartWidgetWV: { value: () => ({ resolution: () => s.tf, _chartWidget: { model: () => ({ mainSeries: () => serie }) } }) } } };
  const document = { querySelector: () => pannello };
  return {
    s,
    evaluate: async (codice) => { const v = new Function('window', 'document', `return (${codice.trim().replace(/;$/, '')})`)(window, document); s.uscite.push(v); return v; },
    setTimeframe: async ({ timeframe }) => { s.tf = String(timeframe); s.caricate = 300; s.tfVisti.push(s.tf); },
  };
}

const RIGHE = sintetici({ n: 400 });
const NETTO = RIGHE.reduce((t, r) => t + r.pnl, 0);
function banco({ righe = RIGHE, aperto = null, bt = {}, pag = {}, apply = { ok: true }, put = { ok: true, status: 200 } } = {}) {
  const p = pagina({ report: comeTV(righe, aperto), ...pag });
  const visti = { put: [], progress: [] };
  const backtest = {
    id: 324, symbol: 'TVC:DJI', timeframe: '60', initial_capital: 100_000, total_trades: RIGHE.length, net_profit: NETTO,
    period_start: `${iso(INIZIO)}T00:00:00.000000Z`, period_end: `${iso(FINE - GIORNO)}T00:00:00.000000Z`, ...bt,
  };
  return {
    p, visti,
    via: () => diagnostica({ analysis_id: 9, backtest_id: 324, command_id: 7 }, {
      api: {
        getBacktest: async () => backtest,
        putMeasurements: async (id, body) => { visti.put.push([id, body]); return put; },
        progress: async (_c, m) => { visti.progress.push(m); },
      },
      applyBacktest: async () => apply, evaluate: p.evaluate, setTimeframe: p.setTimeframe, sleep: async () => {},
    }),
  };
}

test('percorso felice: deposita le misure e le ritorna', async () => {
  const b = banco();
  const out = await b.via();
  assert.equal(out.ok, true, JSON.stringify(out.error));
  const [id, corpo] = b.visti.put[0];
  assert.equal(id, 9);
  assert.deepEqual(Object.keys(corpo), ['schema', 'backtest_id', 'period', 'identity', 'positions', 'unit', 'candles', 'checks', 'tables']);
  assert.equal(corpo.schema, 1);
  assert.equal(corpo.backtest_id, 324);
  assert.equal(corpo.positions, 400);
  assert.equal(corpo.identity.trades, 400);
  assert.equal(corpo.unit.kind, 'risk');
  assert.deepEqual([corpo.period.from, corpo.period.to], [iso(INIZIO), iso(FINE - GIORNO)]);
  assert.match(corpo.period.split_at, /^\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual([corpo.candles.timeframe, corpo.candles.backtest_timeframe], ['60', '60']);
  assert.equal(corpo.checks.length, 10);
  assert.deepEqual(out.checks, corpo.checks);
  assert.ok(b.visti.progress.some((m) => /400 trade/.test(m)));
});

test('report di un altra configurazione: report_mismatch e nessun deposito', async () => {
  const b = banco({ righe: sintetici({ n: 426 }) });
  const out = await b.via();
  assert.equal(out.error.kind, 'report_mismatch');
  assert.match(out.error.detail, /426.*400/);
  assert.equal(b.visti.put.length, 0);
  assert.deepEqual(b.p.s.tfVisti, []);
});

test('stessi trade ma netto diverso: report_mismatch', async () => {
  const b = banco({ bt: { net_profit: NETTO * 1.01 } });
  assert.equal((await b.via()).error.kind, 'report_mismatch');
});

test('il netto si confronta coi trade aperti compresi', async () => {
  const b = banco({ aperto: -218.93, bt: { net_profit: NETTO - 218.92 } });
  const out = await b.via();
  assert.equal(out.ok, true, JSON.stringify(out.error));
  assert.equal(b.visti.put[0][1].identity.trades, 400);
  assert.equal(b.visti.put[0][1].positions, 400);
});

test('tester non esteso, richiesta in volo o report assente: report_unreadable', async () => {
  for (const pag of [{ deep: false }, { stato: 1 }, { report: null }]) {
    const b = banco({ pag });
    assert.equal((await b.via()).error.kind, 'report_unreadable', JSON.stringify(pag));
    assert.equal(b.visti.put.length, 0);
  }
});

const leggi = (p, backtest_tf = '15') => leggiCandele({ evaluate: p.evaluate, setTimeframe: p.setTimeframe, sleep: async () => {}, backtest_tf, from_ms: INIZIO, to_ms: FINE });

test('candele: 15 e 30 non coprono, 60 si: timeframe 60', async () => {
  const p = pagina({ tf: '15', storia: { 15: INIZIO + 60 * GIORNO, 30: INIZIO + 30 * GIORNO } });
  const out = await leggi(p);
  assert.equal(out.timeframe, '60');
  assert.equal(out.copre, true);
  assert.deepEqual(p.s.tfVisti, ['15', '30', '60']);
});

test('candele: un timeframe fuori scala si prova per primo, poi solo quelli piu larghi', async () => {
  const p = pagina({ tf: '60', storia: { 60: INIZIO + 60 * GIORNO, 240: INIZIO + 60 * GIORNO } });
  assert.equal((await leggi(p, '60')).timeframe, 'D');
  assert.deepEqual(p.s.tfVisti, ['60', '240', 'D']);
});

test('candele: nessun timeframe copre: il piu lungo, controlli dopo-uscita insufficient', async () => {
  const tardi = (g) => INIZIO + g * GIORNO;
  const storia = { 60: tardi(60), 240: tardi(40), D: tardi(50) };
  assert.equal((await leggi(pagina({ tf: '60', storia }), '60')).timeframe, '240');
  const b = banco({ pag: { storia } });
  const out = await b.via();
  assert.equal(out.ok, true, JSON.stringify(out.error));
  const stato = (k) => out.checks.find((c) => c.key === k).status;
  for (const k of ['stop_recovery', 'wider_stop_150', 'wider_stop_200', 'exit_giveback']) assert.equal(stato(k), 'insufficient', k);
  assert.notEqual(stato('edge'), 'insufficient');
});

test('nessuna candela oltre period_end esce dalla pagina', async () => {
  const p = pagina({ tf: '60' });
  const out = await leggi(p, '60');
  assert.ok(out.candele.length > 1000);
  assert.ok(out.candele.at(-1)[0] * 1000 < FINE);
  for (const v of p.s.uscite) {
    for (const k of Array.isArray(v?.candele) ? v.candele : []) assert.ok(k[0] * 1000 < FINE);
  }
});

test('una candela che finisce dopo period_end resta nella pagina', async () => {
  // Giornaliere che aprono alle 22:00: quella dell'ultimo giorno contiene il giorno riservato.
  const p = pagina({ tf: 'D', storia: { D: INIZIO - 60 * GIORNO + 22 * 3_600_000 } });
  const out = await leggi(p, 'D');
  assert.ok(out.candele.length > 100);
  assert.ok(out.candele.at(-1)[0] * 1000 + GIORNO <= FINE);
});

test('il grafico dichiara il timeframe nuovo ma ha ancora le candele di prima: si aspetta', async () => {
  const p = pagina({ tf: '15', storia: { 15: INIZIO + 60 * GIORNO } });
  const { evaluate } = p;
  let vecchie = 0;
  p.evaluate = async (c) => {
    if (p.s.tf === '30' && vecchie < 2 && /isLoading/.test(c)) {
      vecchie++;
      p.s.tf = '15';
      try { return { ...(await evaluate(c)), tf: '30', altre: false }; } finally { p.s.tf = '30'; }
    }
    return evaluate(c);
  };
  assert.equal((await leggi(p)).timeframe, '30');
});

test('una pagina che non carica piu non gira all infinito', async () => {
  const p = pagina({ tf: 'D', storia: { D: INIZIO - 10 * GIORNO } });
  p.s.caricate = 1;
  const { evaluate } = p;
  let giri = 0;
  p.evaluate = async (c) => { if (/requestMoreData\(/.test(c)) { giri++; return true; } return evaluate(c); };
  p.setTimeframe = async () => { p.s.caricate = 1; };
  assert.equal((await leggi(p, 'D')).copre, false);
  assert.ok(giri >= 12 && giri < 20, String(giri));
});

test('a fine lavoro il timeframe torna quello del backtest, anche dopo un errore', async () => {
  const b = banco({ pag: { storia: { 60: INIZIO + 60 * GIORNO } } });
  await b.via();
  assert.equal(b.p.s.tf, '60');
  const rotto = banco({ pag: { storia: { 60: INIZIO + 60 * GIORNO } } });
  const { evaluate } = rotto.p;
  const via = diagnostica({ analysis_id: 9, backtest_id: 324 }, {
    api: { getBacktest: async () => ({ id: 324, timeframe: '60', initial_capital: 1e5, total_trades: 400, net_profit: NETTO, period_start: iso(INIZIO), period_end: iso(FINE - GIORNO) }), putMeasurements: async () => ({ ok: true }), progress: async () => {} },
    applyBacktest: async () => ({ ok: true }), sleep: async () => {}, setTimeframe: rotto.p.setTimeframe,
    evaluate: async (c) => { if (rotto.p.s.tf === '240') throw new Error('pagina caduta'); return evaluate(c); },
  });
  await assert.rejects(via, /pagina caduta/);
  assert.equal(rotto.p.s.tf, '60');
});

test('bt_apply fallito: il suo codice risale e non si legge niente', async () => {
  const b = banco({ apply: { ok: false, error: { kind: 'version_mismatch', detail: 'versione diversa' } } });
  const out = await b.via();
  assert.deepEqual(out, { ok: false, error: { kind: 'version_mismatch', detail: 'versione diversa' } });
  assert.equal(b.p.s.uscite.length, 0);
  assert.equal(b.visti.put.length, 0);
});

test('la piattaforma rifiuta: measurements_rejected col messaggio', async () => {
  const b = banco({ put: { ok: false, status: 409, message: 'La diagnosi è già chiusa.' } });
  assert.deepEqual((await b.via()).error, { kind: 'measurements_rejected', detail: 'La diagnosi è già chiusa.' });
});

test('le righe aperte non escono dalla pagina, i tempi e i lati si', async () => {
  const p = pagina({ report: comeTV(RIGHE.slice(0, 3), 12) });
  const out = await leggiTradeDelPeriodo({ evaluate: p.evaluate });
  assert.equal(out.found, true);
  assert.equal(out.righe.length, 3);
  assert.deepEqual(out.righe[1], RIGHE[1]);
  assert.ok(Math.abs(out.net_open_included - (RIGHE.slice(0, 3).reduce((t, r) => t + r.pnl, 0) + 12)) < 1e-6);
});

test('strumento nato dopo l inizio del periodo: bastano le candele che coprono i trade', async () => {
  // Visto dal vivo il 17/12/2026: MES esiste da maggio 2019, periodo dal 2018. Nessun timeframe
  // arrivava all'inizio del periodo, si finiva sulle giornaliere e quattro controlli restavano muti.
  const sposta = 10 * GIORNO;
  const righe = RIGHE.map((r) => ({ ...r, entry_time: r.entry_time + sposta, exit_time: r.exit_time + sposta }));
  const nascita = INIZIO + 8 * GIORNO;
  const b = banco({ righe, pag: { storia: { 60: nascita, 240: nascita, D: nascita } } });
  const out = await b.via();
  assert.equal(out.ok, true, JSON.stringify(out.error));
  assert.equal(out.candles.timeframe, '60');
  assert.notEqual(out.checks.find((c) => c.key === 'stop_recovery').status, 'insufficient');
});

test('candele che cominciano dopo la prima entrata non coprono', async () => {
  const nascita = INIZIO + 8 * GIORNO;
  const out = await banco({ pag: { storia: { 60: nascita, 240: nascita, D: nascita } } }).via();
  assert.equal(out.checks.find((c) => c.key === 'stop_recovery').status, 'insufficient');
});

test('se la replica ha cambiato la versione sul grafico, la diagnosi lo dice, riuscita o no', async () => {
  const version_loaded = { version_number: '1.6.0', tv_version: '2.0' };
  assert.deepEqual((await banco({ apply: { ok: true, version_loaded } }).via()).version_loaded, version_loaded);
  const no = await banco({ apply: { ok: false, error: { kind: 'panel_not_open', detail: 'x' }, version_loaded } }).via();
  assert.deepEqual([no.error.kind, no.version_loaded], ['panel_not_open', version_loaded]);
});
