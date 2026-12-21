import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyBacktest } from '../src/core/btApply.js';

const INFO = [
  { id: 'in_0', name: 'Risk/Reward', type: 'float', group: 'Ingressi' },
  { id: 'in_1', name: 'TF:', type: 'resolution', group: 'Ingressi' },
  { id: 'in_40', name: 'Initial Capital', type: 'float', group: null },
  { id: 'in_44', name: 'Commission Value', type: 'float', group: null },
];

const BT = {
  id: 1056, strategy_name: 'Index Grow Test Claude', symbol: 'TVC:NDQ', timeframe: '15',
  period_start: '2025-09-03T00:00:00.000000Z', period_end: '2026-09-03T00:00:00.000000Z',
  inputs: { 'Risk/Reward': 2, 'TF:': '60' }, applied_inputs: null,
  extra_metrics: { properties: { 'Initial Capital': 100000, 'Commission Value': 0 } },
  total_trades: 10, net_profit: 1234.5,
};

function makeDeps({ bt = BT, studies = [{ id: 'ent-1', name: 'Index Grow Test Claude' }], metrics = { total_trades: 10, net_profit: 1234.5, profit_factor: 1.2 } } = {}) {
  const chart = { symbol: 'EURUSD', resolution: '5', periodo: { label: 'Storico completo', from: null, to: null } };
  let applied = { in_0: 1, in_1: '', in_40: 10000, in_44: 0.5 };
  const seen = { setInputs: [], progress: [], periodi: [] };
  let loading = false;
  let bannerVisto = 0;
  return {
    seen, chart, applied: () => applied,
    deps: {
      api: { getBacktest: async (id) => (id === bt.id ? bt : null), progress: async (_c, m) => { seen.progress.push(m); } },
      getChartState: async () => ({ symbol: chart.symbol, resolution: chart.resolution, studies }),
      readInputsInfo: async () => INFO,
      readInputValues: async () => ({ ...applied }),
      setInputs: async ({ inputs }) => { seen.setInputs.push(inputs); applied = { ...applied, ...inputs }; loading = true; return { updated_inputs: inputs, missing: [] }; },
      setSymbol: async ({ symbol }) => { chart.symbol = symbol; },
      setTimeframe: async ({ timeframe }) => { chart.resolution = String(timeframe); },
      ensureTesterPanel: async () => ({ ok: true }),
      readTestPeriod: async () => ({ ...chart.periodo }),
      setCustomPeriod: async (from, to) => { seen.periodi.push([from, to]); chart.periodo = { label: `${from} — ${to}`, from, to }; return { applied: true, ...chart.periodo }; },
      // Il banner si preme UNA volta e poi non c'e' piu': e' cosi' che si comporta TradingView.
      // Un finto che lo dichiara presente a ogni chiamata farebbe credere a un ricalcolo infinito.
      attendiReportAggiornato: async () => { bannerVisto += 1; return { aggiornato: true, click: bannerVisto === 1 ? 1 : 0 }; },
      aggiornaReportSeObsoleto: async () => ({ cliccato: false }),
      readStrategyLoading: async () => { const l = loading; loading = false; return l; },
      // Lo stato dello studio: sano per default, come ogni altra dep di questo harness. Senza
      // questo stub la guardia chiamerebbe la dep VERA e il test proverebbe a connettersi a
      // TradingView. Chi vuole lo studio rotto lo sovrascrive.
      readStudyStatus: async () => ({ ok: true, type: 0, error: null }),
      // Modello del backtest esteso non leggibile per default: questi test esercitano le attese di
      // prima. Senza stub la dep VERA proverebbe a connettersi a TradingView. Il percorso
      // sincronizzato ha i suoi test in fondo al file.
      readDeepState: async () => ({ found: false }),
      reportObsoleto: async () => false,
      // Strategia gia' visibile per default: la dep vera si collegherebbe a TradingView.
      ensureVisibleFor: async () => ({ found: true, wasHidden: false, visible: true }),
      readReportFor: async () => ({ success: true, metrics }),
      readPanelMetrics: async () => ({ success: true, metrics }),
      sleep: async () => {},
    },
  };
}

test('replica symbol, timeframe, periodo, input di logica e Proprieta per id, e riporta il confronto col backtest', async () => {
  const { deps, seen, chart, applied } = makeDeps();
  const out = await applyBacktest({ backtest_id: 1056, command_id: 7 }, deps);
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.entity_id, 'ent-1');
  assert.equal(chart.symbol, 'TVC:NDQ');
  assert.equal(chart.resolution, '15');
  assert.deepEqual(seen.periodi, [['2025-09-03', '2026-09-03']]);
  assert.deepEqual(seen.setInputs[0], { in_0: 2, in_1: '60', in_40: 100000, in_44: 0 });
  assert.equal(applied().in_44, 0);
  assert.deepEqual(out.applied, { symbol: 'TVC:NDQ', timeframe: '15', period_applied: '2025-09-03 — 2026-09-03', inputs: 2, properties: 2 });
  assert.deepEqual(out.mismatches, []);
  assert.equal(out.vs_backtest.total_trades_delta, 0);
  assert.equal(out.vs_backtest.net_profit_delta_pct, 0);
  assert.equal(out.metrics.total_trades, 10);
});

test('strategia assente sul chart → ok:false con strategy_not_on_chart, e NON si tocca niente', async () => {
  const { deps, seen, chart } = makeDeps({ studies: [{ id: 'x', name: 'Volume' }] });
  const out = await applyBacktest({ backtest_id: 1056 }, deps);
  assert.equal(out.ok, false);
  assert.equal(out.error.kind, 'strategy_not_on_chart');
  assert.match(out.error.detail, /Volume/);
  assert.equal(seen.setInputs.length, 0);
  assert.equal(chart.symbol, 'EURUSD');
});

test('strategia in errore di runtime → strategy_in_error', async () => {
  const { deps } = makeDeps({ studies: [{ id: 'ent-1', name: 'Index Grow Test Claude', error: 'RE10041' }] });
  const out = await applyBacktest({ backtest_id: 1056 }, deps);
  assert.equal(out.ok, false);
  assert.equal(out.error.kind, 'strategy_in_error');
});

test('input del backtest che la strategia non ha → version_mismatch, e NON si imposta niente', async () => {
  const { deps, seen } = makeDeps({ bt: { ...BT, inputs: { 'Risk/Reward': 2, 'Filtro nuovo': true } } });
  const out = await applyBacktest({ backtest_id: 1056 }, deps);
  assert.equal(out.ok, false);
  assert.equal(out.error.kind, 'version_mismatch');
  assert.match(out.error.detail, /Filtro nuovo/);
  assert.equal(seen.setInputs.length, 0);
});

test('applied_inputs (per id) ha la precedenza sul dizionario per nome', async () => {
  const bt = { ...BT, inputs: { 'Risk/Reward': 999 }, applied_inputs: { in_0: { value: 3, type: 'float', block: 'logic' }, in_40: { value: 50000, type: 'float', block: 'property' } } };
  const { deps, seen } = makeDeps({ bt });
  const out = await applyBacktest({ backtest_id: 1056 }, deps);
  assert.equal(out.ok, true);
  assert.equal(seen.setInputs[0].in_0, 3);
  assert.equal(seen.setInputs[0].in_40, 50000);
  assert.deepEqual(out.applied.inputs, 1);
  assert.deepEqual(out.applied.properties, 1);
});

test('una Proprieta che la strategia viva non ha si salta con avviso, non e version_mismatch', async () => {
  const bt = { ...BT, extra_metrics: { properties: { 'Initial Capital': 100000, 'Use Bar Magnifier': false } } };
  const { deps } = makeDeps({ bt });
  const out = await applyBacktest({ backtest_id: 1056 }, deps);
  assert.equal(out.ok, true);
  assert.deepEqual(out.properties_skipped, ['Use Bar Magnifier']);
});

test('periodo non applicato → period_not_applied', async () => {
  const { deps } = makeDeps();
  deps.setCustomPeriod = async () => ({ applied: false, error: 'voce non trovata', from: null, to: null, label: null });
  const out = await applyBacktest({ backtest_id: 1056 }, deps);
  assert.equal(out.ok, false);
  assert.equal(out.error.kind, 'period_not_applied');
});

test('readback finale diverso dal richiesto → mismatches con nome, atteso e letto', async () => {
  const { deps } = makeDeps();
  // Il chart "accetta" il set ma rilegge 0.5 su Commission Value: e' il no-op silenzioso.
  deps.readInputValues = async () => ({ in_0: 2, in_1: '60', in_40: 100000, in_44: 0.5 });
  const out = await applyBacktest({ backtest_id: 1056 }, deps);
  assert.equal(out.ok, true);
  assert.deepEqual(out.mismatches, [{ id: 'in_44', key: 'Commission Value', expected: 0, actual: 0.5 }]);
});

test('readback: stringa vuota vs 0 e boolean vs numero NON sono uguali; "60" vs 60 si', async () => {
  const bt = { ...BT, inputs: { 'Risk/Reward': 0, 'TF:': 60 }, extra_metrics: { properties: { 'Initial Capital': 1 } } };
  const { deps } = makeDeps({ bt });
  // Number('') === 0 e Number(true) === 1: senza guardia sui tipi passerebbero come uguali.
  deps.readInputValues = async () => ({ in_0: '', in_1: '60', in_40: true, in_44: 0.5 });
  const out = await applyBacktest({ backtest_id: 1056 }, deps);
  assert.equal(out.ok, true);
  assert.deepEqual(out.mismatches, [
    { id: 'in_0', key: 'Risk/Reward', expected: 0, actual: '' },
    { id: 'in_40', key: 'Initial Capital', expected: 1, actual: true },
  ]);
});

test('backtest inesistente → backtest_not_found', async () => {
  const { deps } = makeDeps();
  const out = await applyBacktest({ backtest_id: 1 }, deps);
  assert.equal(out.ok, false);
  assert.equal(out.error.kind, 'backtest_not_found');
});

// ---- Pannello in ritardo: la difesa e' la baseline prima del set + la rilettura su identita' ----

const OLD = { total_trades: 10, net_profit: 100 };
const NEW = { total_trades: 50, net_profit: 500 };

/** Pannello che mostra i numeri VECCHI per le prime `lag` letture dopo il set, poi i nuovi (mai, se lag=Infinity). */
function pannelloInRitardo(h, { lag }) {
  let dopoSet = false;
  let letture = 0;
  const leggi = async () => {
    if (!dopoSet) return { success: true, metrics: OLD };
    letture += 1;
    return { success: true, metrics: letture > lag ? NEW : OLD };
  };
  const setInputsOrig = h.deps.setInputs;
  h.deps.setInputs = async (a) => { const r = await setInputsOrig(a); dopoSet = true; return r; };
  h.deps.readReportFor = leggi;
  h.deps.readPanelMetrics = leggi;
  return { letture: () => letture };
}

test('pannello in ritardo di 6 letture, banner sparito → la rilettura aggancia le metriche nuove', async () => {
  const h = makeDeps();
  pannelloInRitardo(h, { lag: 6 });
  const out = await applyBacktest({ backtest_id: 1056 }, h.deps);
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.metrics.total_trades, 50);
  assert.match(out.warning, /pannello in ritardo/);
});

test('pannello fermo sui numeri vecchi e banner ancora su → stale_metrics con applied_so_far', async () => {
  const h = makeDeps();
  pannelloInRitardo(h, { lag: Infinity });
  h.deps.attendiReportAggiornato = async () => ({ aggiornato: false, click: 2 });
  const out = await applyBacktest({ backtest_id: 1056 }, h.deps);
  assert.equal(out.ok, false);
  assert.equal(out.error.kind, 'stale_metrics');
  assert.equal(out.applied_so_far.inputs_set, true);
  assert.equal(out.applied_so_far.symbol, 'TVC:NDQ');
  assert.equal(out.applied_so_far.period, '2025-09-03 — 2026-09-03');
});

test('chart gia sui valori del backtest e metriche ferme → ok, nessuna accusa di stale', async () => {
  const h = makeDeps();
  const gia = { in_0: 2, in_1: '60', in_40: 100000, in_44: 0 };
  h.deps.readInputValues = async () => ({ ...gia });
  const out = await applyBacktest({ backtest_id: 1056 }, h.deps);
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.warning, undefined);
  assert.deepEqual(out.mismatches, []);
});

test('chart quasi sui valori del backtest (un input diverso) e pannello che non si muove mai, banner sparito → ok con warning "identiche"', async () => {
  const h = makeDeps();
  const quasi = { in_0: 2, in_1: '60', in_40: 100000, in_44: 0.5 }; // in_44 resta diverso dal richiesto (0)
  h.deps.readInputValues = async () => ({ ...quasi });
  pannelloInRitardo(h, { lag: Infinity });
  const out = await applyBacktest({ backtest_id: 1056 }, h.deps);
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.match(out.warning, /identiche/);
});

test('periodo ristretto e pannello illeggibile → metrics_unreadable con applied_so_far', async () => {
  const h = makeDeps();
  h.deps.readPanelMetrics = async () => ({ success: false, retryable: true, error: 'pannello illeggibile' });
  // sleep e' stub: il timeout va tenuto corto, altrimenti la fase di stabilita' gira a vuoto 45 s.
  const out = await applyBacktest({ backtest_id: 1056, recalc_timeout_ms: 50 }, h.deps);
  assert.equal(out.ok, false);
  assert.equal(out.error.kind, 'metrics_unreadable');
  assert.match(out.error.detail, /pannello illeggibile/);
  assert.equal(out.applied_so_far.inputs_set, true);
});

test('fallimento di contesto dopo aver toccato il chart → applied_so_far con inputs_set:false', async () => {
  const { deps } = makeDeps();
  deps.setCustomPeriod = async () => ({ applied: false, error: 'voce non trovata', from: null, to: null, label: null });
  const out = await applyBacktest({ backtest_id: 1056 }, deps);
  assert.equal(out.error.kind, 'period_not_applied');
  assert.deepEqual(out.applied_so_far, { symbol: 'TVC:NDQ', timeframe: '15', period: null, inputs_set: false });
});

test('applied_inputs: la Proprieta saltata si riporta per nome, non per id', async () => {
  const bt = { ...BT, applied_inputs: { in_0: { name: 'Risk/Reward', value: 3, type: 'float', block: 'logic' }, in_1: { name: 'TF:', value: null, type: 'resolution', block: 'logic' }, in_99: { name: 'Use Bar Magnifier', value: false, type: 'bool', block: 'property' } } };
  const { deps } = makeDeps({ bt });
  const out = await applyBacktest({ backtest_id: 1056 }, deps);
  assert.equal(out.ok, true);
  assert.deepEqual(out.properties_skipped, ['Use Bar Magnifier']);
});

// ⛔ Un comando che dichiara riuscito un chart rotto e' peggio di un comando fallito ⛔
// Successo il 2026-09-04 sul #1050: "COMPLETATO", badge rosso su TradingView ("Can't parse pine"),
// tester a 0 trade contro i 124 del backtest. Scrivere un input PUO' rompere lo studio, e uno
// studio rotto non si distingue da una strategia che non fa trade se non glielo si chiede.
test('se applicare gli input rompe la strategia, il comando FALLISCE e lo dice', async () => {
  const { deps } = makeDeps();
  let scritto = false;
  const setOrig = deps.setInputs;
  deps.setInputs = async (a) => { scritto = true; return setOrig(a); };
  deps.readStudyStatus = async () => (scritto ? { ok: false, type: 3, error: "Can't parse pine" } : { ok: true });
  const out = await applyBacktest({ backtest_id: 1056 }, deps);
  assert.equal(out.ok, false);
  assert.equal(out.error.kind, 'strategy_in_error');
  assert.match(out.error.detail, /Can't parse pine/);
  assert.match(out.error.detail, /ricarica la strategia/);
  assert.equal(out.applied_so_far.inputs_set, true, 'il chart e stato toccato e va detto');
});

test('lo stato illeggibile non inventa un guasto: si prosegue', async () => {
  const { deps } = makeDeps();
  deps.readStudyStatus = async () => { throw new Error('CDP non risponde'); };
  const out = await applyBacktest({ backtest_id: 1056 }, deps);
  assert.equal(out.ok, true);
});

// Il caso del #1050: il dizionario per nome porta `TF:` a null. Scriverlo rompeva la strategia.
test('un valore null del backtest non si scrive, si segnala', async () => {
  const bt = { ...BT, inputs: { 'Risk/Reward': 2, 'TF:': null } };
  const { deps, seen } = makeDeps({ bt });
  const out = await applyBacktest({ backtest_id: 1056 }, deps);
  assert.equal(out.ok, true, JSON.stringify(out.error));
  assert.equal('in_1' in seen.setInputs[0], false, 'il null non deve arrivare al chart');
  assert.deepEqual(out.null_skipped, ['TF:']);
  assert.equal(out.applied.inputs, 1);
});

// Il pulsante del periodo vive nel pannello Strategy Tester. Se il backtest e' gia' sul contesto
// del chart, `applicaContestoRun` non lo apre (apre solo dopo un cambio di symbol/TF) — e senza
// pannello il periodo non si imposta. #1009, 2026-09-04: "pulsante del periodo non presente".
test('il pannello Strategy Tester si apre sempre, anche quando il contesto non cambia', async () => {
  const { deps, seen, chart } = makeDeps();
  chart.symbol = 'TVC:NDQ';
  chart.resolution = '15';
  let aperture = 0;
  deps.ensureTesterPanel = async () => { aperture += 1; return { ok: true }; };
  const out = await applyBacktest({ backtest_id: 1056 }, deps);
  assert.equal(out.ok, true, JSON.stringify(out.error));
  assert.ok(aperture >= 1, 'il pannello va garantito anche senza cambio di contesto');
  assert.deepEqual(seen.periodi, [['2025-09-03', '2026-09-03']], 'e il periodo si imposta lo stesso');
});

test('pannello non apribile: si ferma con panel_not_open, senza toccare gli input', async () => {
  const { deps, seen } = makeDeps();
  deps.ensureTesterPanel = async () => ({ ok: false, error: 'pannello Strategy Tester non pronto' });
  const out = await applyBacktest({ backtest_id: 1056 }, deps);
  assert.equal(out.ok, false);
  assert.equal(out.error.kind, 'panel_not_open');
  assert.match(out.error.detail, /Aprilo su TradingView/);
  assert.equal(seen.setInputs.length, 0);
});

// Il banner puo' comparire DOPO che il ricalcolo sembrava finito: con un periodo personalizzato
// e' quello che succede. Se non lo si guarda un'ultima volta, il comando consegna i numeri di
// prima e all'utente resta il pannello che dice "obsoleto". #1009, 2026-09-04.
test('se il report torna obsoleto a ricalcolo finito, si preme e si rilegge', async () => {
  const { deps, seen } = makeDeps();
  let giro = 0;
  let vecchie = true;
  deps.attendiReportAggiornato = async () => {
    giro += 1;
    if (giro === 1) return { aggiornato: true, click: 0 };   // il banner non e' ancora comparso
    vecchie = false;                                          // premuto al secondo giro
    return { aggiornato: true, click: 1 };
  };
  deps.readReportFor = async () => ({ success: true, metrics: vecchie ? { total_trades: 3, net_profit: 1 } : { total_trades: 10, net_profit: 1234.5 } });
  deps.readPanelMetrics = deps.readReportFor;
  const out = await applyBacktest({ backtest_id: 1056 }, deps);
  assert.equal(out.ok, true, JSON.stringify(out.error));
  assert.equal(out.metrics.total_trades, 10, 'devono essere le metriche DOPO il click, non quelle prima');
  assert.equal(out.vs_backtest.total_trades_delta, 0);
  assert.match(out.warning, /secondo giro/);
  assert.ok(seen.progress.some((p) => /Aggiorna report/.test(p)), seen.progress.join('|'));
});

// ── colori, input illeggibili, strategia nascosta (2026-09-21, VWAP Reversal #1306) ──────────

test('gli input colore del backtest non si scrivono mai sul chart', async () => {
  const bt = {
    ...BT,
    applied_inputs: {
      in_0: { value: 2, type: 'float', block: 'logic', name: 'Risk/Reward' },
      in_1: { value: null, type: 'resolution', block: 'logic', name: 'TF:' },
      in_9: { value: 4285267791, type: 'color', block: 'logic', name: 'VWAP con prezzo sopra' },
    },
  };
  const { deps, seen } = makeDeps({ bt });
  deps.readInputsInfo = async () => [...INFO, { id: 'in_9', name: 'VWAP con prezzo sopra', type: 'color', group: 'Grafica' }];
  const r = await applyBacktest({ backtest_id: 1056 }, deps);
  assert.equal(r.ok, true);
  assert.ok(seen.setInputs.every((s) => !('in_9' in s)), 'un colore e arrivato a setInputs');
  assert.deepEqual(r.colors_skipped, ['VWAP con prezzo sopra']);
  assert.deepEqual(r.mismatches, []);
});

test('strategia con input gia illeggibili prima di toccarla → inputs_unreadable, e NON si scrive niente', async () => {
  const { deps, seen } = makeDeps();
  deps.readInputValues = async () => ({});
  const r = await applyBacktest({ backtest_id: 1056 }, deps);
  assert.equal(r.ok, false);
  assert.equal(r.error.kind, 'inputs_unreadable');
  assert.match(r.error.detail, /rimuovi/i);
  assert.equal(seen.setInputs.length, 0);
});

test('input illeggibili DOPO il set → inputs_unreadable, non "N input non confermati"', async () => {
  const { deps } = makeDeps();
  let dopoIlSet = false;
  const set = deps.setInputs;
  deps.setInputs = async (a) => { dopoIlSet = true; return set(a); };
  const leggi = deps.readInputValues;
  deps.readInputValues = async () => (dopoIlSet ? {} : leggi());
  const r = await applyBacktest({ backtest_id: 1056 }, deps);
  assert.equal(r.ok, false);
  assert.equal(r.error.kind, 'inputs_unreadable');
  assert.equal(r.applied_so_far.inputs_set, true);
});

test('strategia nascosta: si rende visibile prima di tutto, come fa il grind', async () => {
  const { deps, seen } = makeDeps();
  const ordine = [];
  deps.ensureVisibleFor = async (id) => { ordine.push(`visible:${id}`); return { found: true, wasHidden: true, visible: true }; };
  const pannello = deps.ensureTesterPanel;
  deps.ensureTesterPanel = async () => { ordine.push('panel'); return pannello(); };
  const r = await applyBacktest({ backtest_id: 1056 }, deps);
  assert.equal(r.ok, true);
  assert.deepEqual(ordine.slice(0, 2), ['visible:ent-1', 'panel']);
  assert.equal(r.made_visible, true);
  assert.ok(seen.progress.some((m) => /nascosta/.test(m)));
});

test('strategia che non si riesce a rendere visibile → strategy_hidden, senza toccare niente', async () => {
  const { deps, seen } = makeDeps();
  deps.ensureVisibleFor = async () => ({ found: true, wasHidden: true, visible: false });
  const r = await applyBacktest({ backtest_id: 1056 }, deps);
  assert.equal(r.ok, false);
  assert.equal(r.error.kind, 'strategy_hidden');
  assert.equal(seen.setInputs.length, 0);
});

// ── Tester in modalita' ESTESO che si comporta come quello vero (helpers/testerFinto.js) ──
// Le richieste impiegano secondi, il banner sparisce al click e non compare mentre una richiesta e'
// in volo: le condizioni in cui le attese basate sul banner leggevano i numeri di prima.
const { creaTesterFinto } = await import('./helpers/testerFinto.js');

function depsEsteso(tv, bt, { modelloLeggibile = true } = {}) {
  const progress = [];
  return {
    progress,
    deps: {
      api: { getBacktest: async (id) => (id === bt.id ? bt : null), progress: async (_c, m) => { progress.push(m); } },
      getChartState: async () => ({ symbol: 'TVC:DJI', resolution: '5', studies: [{ id: 'ent-1', name: bt.strategy_name }] }),
      readInputsInfo: async () => ([
        { id: 'in_0', name: 'Risk/Reward', type: 'float', group: 'Ingressi' },
        { id: 'in_40', name: 'Initial Capital', type: 'float', group: null },
      ]),
      readInputValues: async () => ({ ...tv.stato.inputs }),
      setInputs: async ({ inputs }) => { tv.setInputs(inputs); return { updated_inputs: inputs, missing: [] }; },
      setSymbol: async () => {}, setTimeframe: async () => {},
      ensureTesterPanel: async () => ({ ok: true }),
      readTestPeriod: async () => ({ label: `${tv.stato.periodo.from} — ${tv.stato.periodo.to}`, ...tv.stato.periodo }),
      setCustomPeriod: async (from, to) => { tv.setPeriodo({ from, to }); return { applied: true, label: `${from} — ${to}`, from, to }; },
      aggiornaReportSeObsoleto: async () => tv.cliccaAggiorna(),
      attendiReportAggiornato: async () => {
        let click = 0;
        await tv.sleep(500);
        for (;;) {
          const e = tv.cliccaAggiorna();
          if (e.cliccato) click += 1;
          else if (!tv.reportObsoleto()) return { aggiornato: true, click };
          await tv.sleep(1000);
        }
      },
      readStrategyLoading: async () => tv.strategiaInCaricamento(),
      readStudyStatus: async () => ({ ok: true, type: 0, error: null }),
      ensureVisibleFor: async () => ({ found: true, wasHidden: false, visible: true }),
      readReportFor: async () => ({ success: true, metrics: tv.metricheMostrate() }),
      readPanelMetrics: async () => ({ success: true, source: 'panel', metrics: tv.metricheMostrate() }),
      readDeepState: async () => (modelloLeggibile ? tv.readDeepState() : { found: false }),
      reportObsoleto: async () => tv.reportObsoleto(),
      sleep: tv.sleep, now: tv.now,
    },
  };
}

const P1E = { from: '2022-12-08', to: '2023-12-08' };
const P4E = { from: '2020-01-01', to: '2023-12-08' };
const btEsteso = (tv, rr) => {
  const vero = tv.metricheDi(P4E, { in_0: rr, in_40: 10000 });
  return {
    id: 263, strategy_name: 'NDQ Box Strategy', symbol: 'TVC:DJI', timeframe: '5',
    period_start: `${P4E.from}T00:00:00.000000Z`, period_end: `${P4E.to}T00:00:00.000000Z`,
    inputs: { 'Risk/Reward': rr }, applied_inputs: null,
    extra_metrics: { properties: { 'Initial Capital': 10000 } },
    total_trades: vero.total_trades, net_profit: vero.net_profit,
  };
};

test('esteso: cambia periodo e input insieme e legge il report dei PROPRI input, non quello in arrivo da prima', async () => {
  const tv = creaTesterFinto({ periodo: P1E, inputs: { in_0: 2, in_40: 10000 }, durataMs: 6500 });
  const bt = btEsteso(tv, 1);
  const { deps } = depsEsteso(tv, bt);
  const out = await applyBacktest({ backtest_id: 263 }, deps);
  assert.equal(out.ok, true, JSON.stringify(out.error));
  assert.equal(out.metrics.total_trades, bt.total_trades);
  assert.equal(out.vs_backtest.total_trades_delta, 0);
  assert.deepEqual(tv.stato.mostrato, { periodo: P4E, timeframe: '5', inputs: { in_0: 1, in_40: 10000 } });
});

test('esteso: TradingView rifiuta la richiesta → ok:false con deep_backtest_error, non metriche vecchie', async () => {
  const tv = creaTesterFinto({ periodo: P4E, inputs: { in_0: 2, in_40: 10000 }, durataMs: 3000 });
  const bt = btEsteso(tv, 1);
  const { deps } = depsEsteso(tv, bt);
  tv.rifiuta('not_allowed');
  const out = await applyBacktest({ backtest_id: 263 }, deps);
  assert.equal(out.ok, false);
  assert.equal(out.error.kind, 'deep_backtest_error');
  assert.match(out.error.detail, /not_allowed/);
  assert.equal(out.applied_so_far.inputs_set, true);
});

test('bt_apply con input nuovi sulla strategia viva → version_mismatch senza toccare il grafico', async () => {
  const bt = {
    ...BT,
    applied_inputs: {
      in_0: { name: 'Risk/Reward', type: 'float', value: 3, block: 'logic' },
      in_40: { name: 'Initial Capital', type: 'float', value: 50000, block: 'property' },
    },
  };
  const m = makeDeps({ bt });
  const conNuovo = [
    { id: 'in_0', name: 'Risk/Reward', type: 'float', group: 'Ingressi' },
    { id: 'in_1', name: 'Sposta lo stop a breakeven', type: 'bool', group: 'Ingressi' },
    { id: 'in_42', name: 'Initial Capital', type: 'float', group: null },
  ];
  m.deps.readInputsInfo = async () => conNuovo;
  const out = await applyBacktest({ backtest_id: 1056 }, m.deps);
  assert.equal(out.ok, false);
  assert.equal(out.error.kind, 'version_mismatch');
  assert.match(out.error.detail, /Sposta lo stop a breakeven/);
  assert.equal(m.seen.setInputs.length, 0);
  assert.equal(m.chart.symbol, 'EURUSD');
});

test('deep_backtest_error con Can\'t parse pine → il rimedio e togliere e rimettere la strategia', async () => {
  const tv = creaTesterFinto({ periodo: P4E, inputs: { in_0: 2, in_40: 10000 }, durataMs: 3000 });
  const bt = btEsteso(tv, 1);
  const { deps } = depsEsteso(tv, bt);
  tv.rifiuta("Can't parse pine");
  const out = await applyBacktest({ backtest_id: 263 }, deps);
  assert.equal(out.error.kind, 'deep_backtest_error');
  assert.match(out.error.detail, /togli la strategia dal grafico/i);
  assert.doesNotMatch(out.error.detail, /Riavvia TradingView/);
});

test('deep_backtest_error con altro testo → rimedio invariato (riavvia TradingView)', async () => {
  const tv = creaTesterFinto({ periodo: P4E, inputs: { in_0: 2, in_40: 10000 }, durataMs: 3000 });
  const bt = btEsteso(tv, 1);
  const { deps } = depsEsteso(tv, bt);
  tv.rifiuta('not_allowed');
  const out = await applyBacktest({ backtest_id: 263 }, deps);
  assert.match(out.error.detail, /Riavvia TradingView/);
});

// --- La versione della strategia -----------------------------------------------------------------

const BT_VER = { ...BT, project_version: { id: 16, version_number: '1.6.0' } };

test('versione diversa che non si riesce a mettere → version_mismatch, e il grafico non si tocca', async () => {
  const { deps, seen, chart } = makeDeps({ bt: BT_VER });
  let visibilita = 0;
  deps.ensureVisibleFor = async () => { visibilita += 1; return { found: true, visible: true }; };
  deps.verificaVersione = async () => ({ ok: false, script_id: 'USER;a', tv_version: '3.0' });
  deps.caricaVersione = async () => ({ ok: false, motivo: 'nessuna versione salvata ha quel codice', assente: true });
  const out = await applyBacktest({ backtest_id: 1056 }, deps);
  assert.equal(out.error.kind, 'version_mismatch');
  assert.match(out.error.detail, /Il backtest è della 1\.6\.0, sul grafico c'è un altro codice/);
  assert.match(out.error.detail, /Cosa fare/);
  assert.deepEqual([seen.setInputs.length, seen.periodi.length, chart.symbol, visibilita], [0, 0, 'EURUSD', 0]);
});

test('versione diversa caricata → tutto usa il nuovo studio, e lo dicono console e risultato', async () => {
  const { deps, seen } = makeDeps({ bt: BT_VER });
  const chiesti = { info: [], valori: [], set: [], report: [], carica: null };
  const spia = (nome, chiave, id = (a) => a) => { const vero = deps[nome]; deps[nome] = async (a) => { chiesti[chiave].push(id(a)); return vero(a); }; };
  spia('readInputsInfo', 'info'); spia('readInputValues', 'valori'); spia('setInputs', 'set', (a) => a.entity_id); spia('readReportFor', 'report');
  deps.verificaVersione = async () => ({ ok: false, script_id: 'USER;a', tv_version: '3.0' });
  deps.caricaVersione = async (a) => { chiesti.carica = a; return { ok: true, entity_id: 'ent-2', tv_version: '2.0', version_number: '1.6.0' }; };
  const out = await applyBacktest({ backtest_id: 1056 }, deps);
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.entity_id, 'ent-2');
  assert.deepEqual([chiesti.carica.script_id, chiesti.carica.version_id, chiesti.carica.entity_id], ['USER;a', 16, 'ent-1']);
  for (const k of ['info', 'valori', 'set']) assert.deepEqual([...new Set(chiesti[k])], ['ent-2'], k);
  assert.equal(chiesti.report.includes('ent-1'), false);
  assert.deepEqual(out.version_loaded, { version_number: '1.6.0', tv_version: '2.0', tv_version_prima: '3.0', entity_id: 'ent-2' });
  assert.match(seen.progress.join('\n'), /adesso c'è la 1\.6\.0/);
});

test('dopo aver caricato la versione, anche un fermo dice cosa c e adesso sul grafico', async () => {
  const { deps } = makeDeps({ bt: BT_VER });
  deps.verificaVersione = async () => ({ ok: false, script_id: 'USER;a', tv_version: '3.0' });
  deps.caricaVersione = async () => ({ ok: true, entity_id: 'ent-2', tv_version: '2.0' });
  deps.ensureTesterPanel = async () => ({ ok: false, error: 'chiuso' });
  const out = await applyBacktest({ backtest_id: 1056 }, deps);
  assert.deepEqual([out.error.kind, out.version_loaded.version_number], ['panel_not_open', '1.6.0']);
});

test('codice non leggibile → si prosegue con un avviso, e restano i controlli sugli input', async () => {
  const { deps, seen } = makeDeps({ bt: BT_VER });
  let caricate = 0;
  deps.verificaVersione = async () => ({ ok: null, motivo: 'TradingView non risponde' });
  deps.caricaVersione = async () => { caricate += 1; return { ok: true }; };
  const out = await applyBacktest({ backtest_id: 1056 }, deps);
  assert.deepEqual([out.ok, caricate], [true, 0]);
  assert.match(out.version_warning, /1\.6\.0.*TradingView non risponde/);
  assert.match(seen.progress[0], /Non ho potuto verificare/);

  const b = makeDeps({ bt: { ...BT_VER, inputs: { 'Filtro nuovo': true } } });
  b.deps.verificaVersione = deps.verificaVersione;
  const fermo = await applyBacktest({ backtest_id: 1056 }, b.deps);
  assert.equal(fermo.error.kind, 'version_mismatch');
  assert.match(fermo.error.detail, /Filtro nuovo/);
});

test('piattaforma senza project_version → nessuna verifica', async () => {
  const { deps } = makeDeps();
  deps.verificaVersione = async () => { throw new Error('non deve essere chiamata'); };
  const out = await applyBacktest({ backtest_id: 1056 }, deps);
  assert.equal(out.ok, true);
  assert.equal('version_warning' in out || 'version_loaded' in out, false);
});

test('versione caricata, stesso periodo e stessi input: le metriche sono della versione NUOVA, anche se la richiesta parte tardi', async () => {
  const metriche = (p, i) => ({ net_profit: i.ver * 1000, net_profit_percent: 0.01, max_drawdown: 10, max_drawdown_percent: 0.005, profit_factor: 1.5, total_trades: i.ver * 100, percent_profitable: 0.5 });
  const tv = creaTesterFinto({ periodo: P4E, inputs: { in_0: 2, in_40: 10000, ver: 3 }, durataMs: 5000, requestIdIniziale: 7, metriche });
  const bt = { ...btEsteso(tv, 2), total_trades: 200, net_profit: 2000, project_version: BT_VER.project_version };
  const { deps } = depsEsteso(tv, bt);
  deps.verificaVersione = async () => ({ ok: false, script_id: 'USER;a', tv_version: '3.0' });
  deps.caricaVersione = async () => { tv.cambiaVersione(2, 6000); return { ok: true, entity_id: 'ent-2', tv_version: '2.0' }; };
  const out = await applyBacktest({ backtest_id: 263 }, deps);
  assert.equal(out.ok, true, JSON.stringify(out.error));
  assert.deepEqual([out.metrics.total_trades, out.vs_backtest.total_trades_delta], [200, 0]);
});

test('strategia in errore: di un altra versione si sostituisce; giusta, non verificabile o senza versione resta strategy_in_error', async () => {
  const prova = async (bt, v) => {
    const { deps } = makeDeps({ bt });
    const vero = deps.getChartState;
    deps.getChartState = async () => { const s = await vero(); return { ...s, studies: s.studies.map((x) => ({ ...x, error: "Can't parse pine" })) }; };
    let caricate = 0;
    deps.verificaVersione = async () => { if (!v) throw new Error('non deve essere chiamata'); return v; };
    deps.caricaVersione = async () => { caricate += 1; return { ok: true, entity_id: 'ent-2', tv_version: '2.0' }; };
    return { out: await applyBacktest({ backtest_id: 1056 }, deps), caricate };
  };
  const altra = await prova(BT_VER, { ok: false, script_id: 'USER;a', tv_version: '3.0' });
  assert.deepEqual([altra.out.ok, altra.out.entity_id, altra.caricate], [true, 'ent-2', 1]);
  for (const [bt, v] of [[BT_VER, { ok: true }], [BT_VER, { ok: null, motivo: 'x' }], [BT, null]]) {
    const { out, caricate } = await prova(bt, v);
    assert.deepEqual([out.error?.kind, caricate], ['strategy_in_error', 0]);
  }
});

test('versione caricata e richiesta che tarda o non parte: metriche nuove o fermo, mai le vecchie', async () => {
  const metriche = (p, i) => ({ net_profit: i.ver * 1000, net_profit_percent: 0.01, max_drawdown: 10, max_drawdown_percent: 0.005, profit_factor: 1.5, total_trades: i.ver * 100, percent_profitable: 0.5 });
  for (const [ritardo, atteso] of [[12000, 'nuove'], [40000, 'fermo'], [Infinity, 'fermo']]) {
    const tv = creaTesterFinto({ periodo: P4E, inputs: { in_0: 2, in_40: 10000, ver: 3 }, durataMs: 5000, requestIdIniziale: 7, metriche });
    const { deps } = depsEsteso(tv, { ...btEsteso(tv, 2), total_trades: 200, net_profit: 2000, project_version: BT_VER.project_version });
    // Pannello chiuso all'inizio: finche' non si apre il modello del tester non c'e'.
    let aperto = false;
    deps.ensureTesterPanel = async () => { aperto = true; return { ok: true }; };
    deps.readDeepState = async () => (aperto ? tv.readDeepState() : { found: false });
    deps.verificaVersione = async () => ({ ok: false, script_id: 'USER;a', tv_version: '3.0' });
    deps.caricaVersione = async () => { tv.cambiaVersione(2, ritardo); return { ok: true, entity_id: 'ent-2', tv_version: '2.0' }; };
    const out = await applyBacktest({ backtest_id: 263 }, deps);
    if (atteso === 'nuove') { assert.equal(out.metrics?.total_trades, 200, JSON.stringify(out)); continue; }
    assert.deepEqual([out.ok, out.error?.kind, 'metrics' in out], [false, 'report_not_synced', false], String(ritardo));
    assert.match(out.error.detail, /non ha ricalcolato.*Aggiorna report/);
    assert.doesNotMatch(out.error.detail, /richiesta_non_partita/);
  }
});

test('finestra nascosta: window_hidden con il rimedio, senza toccare gli input', async () => {
  const { deps, seen } = makeDeps();
  deps.preparaTradingView = async () => ({ ok: false, error: { kind: 'window_hidden', detail: 'La finestra di TradingView è ridotta a icona o coperta. Portala in primo piano e rilancia.' } });
  const out = await applyBacktest({ backtest_id: 1056 }, deps);
  assert.equal(out.ok, false);
  assert.equal(out.error.kind, 'window_hidden');
  assert.match(out.error.detail, /primo piano/);
  assert.equal(seen.setInputs.length, 0);
});

test('versione caricata e nessuna Proprieta archiviata → avviso; con le Proprieta, o senza carico, niente', async () => {
  const senza = { ...BT_VER, extra_metrics: {} };
  for (const [bt, ok, atteso] of [[senza, false, true], [BT_VER, false, false], [senza, true, false]]) {
    const { deps, seen } = makeDeps({ bt });
    deps.verificaVersione = async () => ({ ok, script_id: 'USER;a', tv_version: '3.0' });
    deps.caricaVersione = async () => ({ ok: true, entity_id: 'ent-2', tv_version: '2.0' });
    const out = await applyBacktest({ backtest_id: 1056 }, deps);
    assert.deepEqual([out.ok, 'properties_warning' in out], [true, atteso]);
    assert.equal(/quelle scritte nel codice/.test(seen.progress.join('\n')), atteso);
    if (atteso) assert.match(out.properties_warning, /Nessuna Proprietà.*quelle scritte nel codice/);
  }
});

test('account in uso altrove: nessun carico e nessun input, col motivo vero', async () => {
  const errore = { kind: 'session_disconnected', detail: 'L\'account TradingView è in uso su un altro dispositivo' };
  const { deps } = makeDeps({ bt: { ...BT, project_version: { id: 16, version_number: '1.6.0' } } });
  const fatti = [];
  deps.preparaTradingView = async () => ({ ok: false, error: errore });
  deps.verificaVersione = async () => ({ ok: false, script_id: 'USER;a', tv_version: '3.0' });
  deps.caricaVersione = async () => { fatti.push('carica'); return { ok: false, motivo: 'nessuna risposta in tempo' }; };
  deps.setInputs = async () => { fatti.push('input'); };
  const r = await applyBacktest({ backtest_id: BT.id }, deps);
  assert.deepEqual([r.stopped_reason?.kind ?? r.kind ?? r.error?.kind, fatti], ['session_disconnected', []]);
  // Presa durante il carico.
  deps.preparaTradingView = async () => ({ ok: true });
  deps.guastoPagina = async () => errore;
  const q = await applyBacktest({ backtest_id: BT.id }, deps);
  assert.equal(q.stopped_reason?.kind ?? q.kind ?? q.error?.kind, 'session_disconnected');
});

test('versione che non si carica per un guasto di passaggio: non e\' una versione diversa', async () => {
  const { deps } = makeDeps({ bt: { ...BT, project_version: { id: 16, version_number: '1.6.0' } } });
  deps.preparaTradingView = async () => ({ ok: true });
  deps.verificaVersione = async () => ({ ok: false, script_id: 'USER;a', tv_version: '3.0' });
  deps.caricaVersione = async () => ({ ok: false, motivo: 'nessuna risposta in tempo' });
  const r = await applyBacktest({ backtest_id: BT.id }, deps);
  assert.equal(r.stopped_reason?.kind ?? r.kind ?? r.error?.kind, 'version_not_loaded');
});

test('replica riuscita ma pagina guasta alla fine: non si dice riuscita', async () => {
  for (const kind of ['session_disconnected', 'tradingview_unreachable']) {
    const { deps } = makeDeps();
    deps.guastoPagina = async () => ({ kind, detail: 'guasto' });
    const r = await applyBacktest({ backtest_id: 1056 }, deps);
    assert.equal(r.ok, false);
    assert.equal(r.stopped_reason?.kind ?? r.kind ?? r.error?.kind, kind);
  }
});
