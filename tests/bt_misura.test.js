/**
 * La sola misura fatta dal codice: ordine dei passi, fermi con la classe giusta, ripresa. Il grafico e'
 * finto; bt_grind e' quello vero nei test in fondo (tester esteso finto), una spia negli altri.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { misuraCampagna } from '../src/core/btMisura.js';
import { leggiDefault } from '../src/core/btVersione.js';
import { classeErrore } from '../src/core/btErrori.js';
import { makeApi } from '../src/core/pinealgos.js';
import { creaTesterFinto } from './helpers/testerFinto.js';

const P = { from: '2020-01-01', to: '2023-12-08' };
const DEFAULT = { in_0: 2, in_1: 'Trail', in_2: 4278190335 };
const BACKTEST = {
  id: 77, symbol: 'TVC:DJI', timeframe: '5', period_start: '2020-01-01T00:00:00.000000Z', period_end: '2023-12-08T00:00:00.000000Z',
  net_profit: '1234.5000', net_profit_pct: '0.1234', max_drawdown: '50.0000', max_drawdown_pct: '0.0500', win_rate: '0.5000',
  profit_factor: '1.5000', total_trades: 200, sharpe: null, sortino: null,
  execution_context: { commission: { type: 'cash_per_contract', value: 0 }, slippage_ticks: 0 },
};

/** Piattaforma e grafico finti con uno stato vero: `log` e' la sequenza di cio' che si e' toccato. */
function scena({
  valori = { in_0: 5, in_1: 'Trail', in_2: 1, in_3: 10000, in_4: 0 }, defval = DEFAULT, run = 'pending', campagna = {}, config = null,
  contesto = { symbol: 'TVC:DJI', timeframe: '5' }, periodo = P, studi = null, versione = { ok: true }, carica = null,
} = {}) {
  const tv = creaTesterFinto({ periodo, timeframe: contesto.timeframe, inputs: valori, durataMs: 5000, requestIdIniziale: 7 });
  const log = [];
  const segni = new Map();
  const p = { run: { id: 9, status: run, attempts: 0 }, campagna: { status: 'explored', outcome: null, measure: null, ...campagna }, symbol: contesto.symbol, entity: 'ent1', proprieta: null, finalized: [] };
  const sulGrafico = () => (p.studiAdesso ?? studi ?? [{ id: p.entity, name: 'S' }]);
  const daFare = () => p.campagna.status === 'explored' && p.run.status === 'pending';
  const chiudi = (failure) => { p.run.status = 'failed'; Object.assign(p.campagna, { status: 'closed', outcome: 'not_measured', measure: { backtest_id: null, failure, zero_cost: true, conditions_read: true } }); };
  const misurata = () => { p.run.status = 'done'; Object.assign(p.campagna, { status: 'completed', outcome: 'measured', measure: { backtest_id: 77, failure: null, zero_cost: true, conditions_read: true } }); };
  const VERSIONE = { id: 16, version_number: '1.6.0' };
  const api = {
    campaignState: async () => {
      log.push('stato');
      return {
        id: 3, kind: 'measure', project_id: 4, expected_version: VERSIONE, symbol: 'TVC:DJI', timeframe: '5', ...p.campagna,
        finalists: { session_id: 36, runs: [{ id: 9, kind: 'finalist', status: p.run.status, backtest_id: null }] },
        next: daFare() ? { action: 'run_finalists', phase_id: null, session_id: 36, run_ids: [9] } : { action: 'none', phase_id: null },
      };
    },
    getProject: async () => ({ id: 4, name: 'S' }),
    getBacktest: async () => { log.push('backtest'); return BACKTEST; },
    getRun: async () => ({
      ...p.run, symbol: 'TVC:DJI', timeframe: '5', period_start: P.from, period_end: P.to,
      input_set: [], input_config: config, expected_version: { ...VERSIONE, load: true },
    }),
    listRuns: async (_s, st) => (p.run.status === st ? [{ id: 9 }] : []),
    reclaimRun: async () => { log.push('in coda'); p.run.status = 'pending'; return {}; },
    markRunning: async () => { p.run.status = 'running'; p.run.attempts += 1; },
    markFailed: async (_id, e) => { chiudi(e); return { data: { status: 'failed' } }; },
    sendMeasurement: async (_id, properties) => { log.push('proprieta'); p.proprieta = properties; return { ok: true }; },
    stageEquity: async () => ({}),
    finalize: async (_id, payload) => { p.finalized.push(payload); misurata(); return {}; },
    progress: async () => null,
  };
  const deps = {
    api,
    preparaTradingView: async () => { log.push('prepara'); return { ok: true }; },
    getChartState: async () => ({ symbol: p.symbol, resolution: tv.stato.timeframe, studies: sulGrafico() }),
    elencoStudi: async () => sulGrafico().map((x) => ({ strategia: true, ...x })),
    verificaVersione: async () => { log.push('versione'); return { script_id: 'USER;a', tv_version: '3.0', ...(p.entity === 'ent2' ? { ok: true } : versione) }; },
    caricaVersione: async (a) => {
      log.push('carica');
      if (!carica) return { ok: false, motivo: 'non è fra quelle salvate', assente: true };
      p.entity = 'ent2'; p.studiAdesso = [{ id: 'ent2', name: 'S' }]; p.carico = a; segni.set('ent2', a.riferimento ?? null); tv.cambiaVersione(1, 0);
      return { ok: true, entity_id: 'ent2', tv_version: '2.0', ...(!a.entity_id && { proprieta_default: true }) };
    },
    ensureVisibleFor: async () => ({ found: true, wasHidden: false, visible: true }), setStrategyVisibility: async () => true,
    ensureTesterPanel: async () => ({ ok: true }),
    setSymbol: async ({ symbol }) => { log.push('mercato'); p.symbol = symbol; tv.setTimeframe(tv.stato.timeframe); },
    setTimeframe: async ({ timeframe }) => { log.push('timeframe'); tv.setTimeframe(timeframe); },
    readTestPeriod: async () => ({ label: 'p', ...tv.stato.periodo }),
    setCustomPeriod: async (from, to) => { log.push('periodo'); tv.setPeriodo({ from, to }); return { applied: true, label: 'p', from, to }; },
    readInputsInfo: async () => [
      { id: 'in_0', name: 'Stop', type: 'float', group: 'G' }, { id: 'in_1', name: 'Mode', type: 'text', group: 'G' },
      { id: 'in_2', name: 'Colore', type: 'color', group: 'G' }, { id: 'in_3', name: 'Initial Capital', type: 'float', group: null },
      { id: 'in_4', name: 'Commission Value', type: 'float', group: null },
    ],
    readInputValues: async () => ({ ...tv.stato.inputs }),
    leggiDefault: async () => defval && Object.fromEntries(Object.keys(valori).map((id) => [id, {
      ...(defval[id] !== undefined && { def: defval[id] }), ...(tv.stato.inputs[id] != null && { val: tv.stato.inputs[id] }),
    }])),
    setInputs: async ({ entity_id, inputs }) => { log.push(`input ${entity_id} ${JSON.stringify(inputs)}`); tv.setInputs(inputs); return { updated_inputs: inputs, missing: [] }; },
    readStudyStatus: async () => ({ ok: true, type: 0, error: null }), readStrategyLoading: async () => tv.strategiaInCaricamento(),
    readPanelMetrics: async () => ({ success: true, source: 'panel', metrics: tv.metricheMostrate() }),
    readReportFor: async () => ({ success: true, metrics: tv.metricheMostrate() }),
    readPeriodReport: async () => ({ found: false, error: 'stub' }), readCommissionFor: async () => ({ success: false }),
    aggiornaReportSeObsoleto: async () => tv.cliccaAggiorna(),
    attendiReportAggiornato: async () => { await tv.sleep(500); return { aggiornato: true, click: tv.cliccaAggiorna().cliccato ? 1 : 0 }; },
    readDeepState: async () => tv.readDeepState(), reportObsoleto: async () => tv.reportObsoleto(),
    segnoReport: {
      leggi: async (id) => (segni.has(id) ? segni.get(id) : undefined),
      metti: async (id, r) => { segni.set(id, r ?? null); }, togli: async (id) => { segni.delete(id); },
    },
    captureScreenshot: async () => ({ file_path: '/tmp/shot.png' }), setPanelMaximized: async () => ({ ok: true, prima: 'normal' }),
    sleep: tv.sleep, now: tv.now,
  };
  const spia = async (opts) => { log.push('misura'); p.opts = opts; misurata(); return { rows: [{ run_id: 9, status: 'done' }], stopped_reason: null }; };
  return {
    p, tv, log, deps, segni, chiudi, misurata,
    /** Con bt_grind finto. */
    via: (extra = {}) => misuraCampagna({ campaign_id: 3, command_id: 5 }, { ...deps, grindSession: spia, ...extra }),
    /** Con bt_grind vero. */
    vera: (extra = {}) => misuraCampagna({ campaign_id: 3, command_id: 5 }, { ...deps, ...extra }),
  };
}
const scritti = (log) => log.filter((x) => x.startsWith('input'));
const intoccata = (s) => { assert.equal(s.p.run.status, 'pending'); assert.equal(s.p.campagna.status, 'explored'); assert.ok(!s.log.includes('misura')); };

test('ordine dei passi, colori mai scritti, e i numeri coi nomi dell\'API', async () => {
  const s = scena({ contesto: { symbol: 'TVC:NDQ', timeframe: '15' }, periodo: { from: '2019-01-01', to: '2020-01-01' } });
  const r = await s.via();
  assert.deepEqual(s.log, ['stato', 'prepara', 'versione', 'mercato', 'timeframe', 'periodo', 'input ent1 {"in_0":2}', 'proprieta', 'misura', 'stato', 'backtest']);
  assert.deepEqual(s.p.opts, { session_id: 36, run_ids: [9], entity_id: 'ent1', command_id: 5 });
  assert.deepEqual(s.p.proprieta, { 'Initial Capital': 10000, 'Commission Value': 0 });
  assert.deepEqual(Object.keys(r), ['ok', 'backtest_id', 'metrics']);
  assert.equal(r.backtest_id, 77);
  assert.deepEqual(r.metrics, {
    symbol: 'TVC:DJI', timeframe: '5', period_start: BACKTEST.period_start, period_end: BACKTEST.period_end,
    net_profit: '1234.5000', net_profit_pct: '0.1234', max_drawdown: '50.0000', max_drawdown_pct: '0.0500', win_rate: '0.5000',
    profit_factor: '1.5000', total_trades: 200, sharpe: null, sortino: null,
    zero_cost: true, conditions_read: true, commission: { type: 'cash_per_contract', value: 0 }, slippage_ticks: 0,
  });
});

test('grafico gia\' a posto: nessun input scritto', async () => {
  const s = scena({ valori: { ...DEFAULT, in_3: 10000 } });
  assert.equal((await s.via()).ok, true);
  assert.deepEqual(scritti(s.log), []);
});

test('versione diversa che non si carica: niente input, niente mercato, la run resta in coda', async () => {
  const s = scena({ versione: { ok: false } });
  const r = await s.via();
  assert.deepEqual([r.ok, r.classe], [false, 'configurazione']);
  assert.match(r.error, /^version_mismatch: .*non è fra quelle salvate/);
  assert.deepEqual(s.log, ['stato', 'prepara', 'versione', 'carica']);
  intoccata(s);
});

test('versione caricata: gli input si scrivono sullo studio nuovo', async () => {
  const s = scena({ versione: { ok: false }, carica: true });
  assert.equal((await s.via()).ok, true);
  assert.deepEqual(scritti(s.log), ['input ent2 {"in_0":2}']);
  assert.equal(s.p.opts.entity_id, 'ent2');
});

test('versione non verificabile: si misura e lo si dice', async () => {
  const r = await scena({ versione: { ok: null, motivo: 'codice non visibile' } }).via();
  assert.match(r.metrics.version_warning, /1\.6\.0.*codice non visibile/);
});

test('default che non si legge, nullo o di un altro tipo: configurazione, e non si scrive niente', async () => {
  for (const defval of [null, { in_1: 'Trail' }, { in_0: null, in_1: 'Trail' }, { in_0: true, in_1: 'Trail' }]) {
    const s = scena({ defval: defval && { ...defval, in_0: defval.in_0 ?? undefined } });
    const r = await s.via();
    assert.deepEqual([r.ok, r.classe], [false, 'configurazione'], JSON.stringify(defval));
    assert.match(r.error, defval ? /^strategy_default_unreadable: .*Stop/ : /^strategy_default_unreadable: /);
    assert.deepEqual(scritti(s.log), []);
    intoccata(s);
  }
});

test('nessun valore leggibile (studio compromesso): non ci si scrive sopra', async () => {
  const s = scena();
  const r = await s.via({ leggiDefault: async () => ({ in_0: { def: 2 }, in_1: { def: 'Trail' } }) });
  assert.match(r.error, /^strategy_inputs_unreadable: /);
  assert.deepEqual(scritti(s.log), []);
  intoccata(s);
});

test('valore di adesso non leggibile: non ci si scrive sopra; vuoto con default vuoto va bene', async () => {
  const con = (in_0) => ({ leggiDefault: async () => ({ in_0, in_1: { def: 'Trail', val: 'Trail' } }) });
  const s = scena();
  const r = await s.via(con({ def: 2 }));
  assert.match(r.error, /^strategy_default_unreadable: .*Stop/);
  assert.deepEqual(scritti(s.log), []);
  intoccata(s);
  const v = scena();
  assert.equal((await v.via(con({ def: '' }))).ok, true);
  assert.deepEqual(scritti(v.log), []);
});

test('un\'altra strategia sul grafico, con o senza la sua: rifiuto prima di toccare qualcosa', async () => {
  for (const studi of [[{ id: 'ent1', name: 'S' }, { id: 'x', name: 'Altra' }], [{ id: 'x', name: 'Altra' }]]) {
    const s = scena({ studi, carica: true, versione: { ok: false } });
    const r = await s.via();
    assert.equal(r.classe, 'configurazione');
    assert.match(r.error, /^strategy_ambiguous: .*«S».*«Altra»/);
    assert.ok(!s.log.includes('prepara') && !s.log.includes('carica'));
    intoccata(s);
  }
  // Un indicatore non conta.
  assert.equal((await scena({ studi: [{ id: 'ent1', name: 'S' }, { id: 'i', name: 'RSI', strategia: false }] }).via()).ok, true);
});

test('dopo il carico ne resta piu\' di una: ci si ferma prima degli input', async () => {
  const s = scena({ versione: { ok: false }, carica: true });
  const { caricaVersione } = s.deps;
  const r = await s.via({ caricaVersione: async (a) => { const c = await caricaVersione(a); s.p.studiAdesso.push({ id: 'ent1', name: 'S' }); return c; } });
  assert.match(r.error, /^strategy_ambiguous: /);
  assert.deepEqual(scritti(s.log), []);
  intoccata(s);
});

test('grafico vuoto: la strategia si aggiunge, si misura, e si dice che le Proprieta\' sono del codice', async () => {
  for (const cieco of [false, true]) {
    const s = scena({ studi: [], carica: true, valori: { ...DEFAULT, in_3: 10000, in_4: 0 } });
    // Cieco: il tester si legge solo da quando il pannello si apre, col report gia' arrivato.
    const r = await s.vera(cieco ? {
      preparaTradingView: async () => { s.log.push('prepara'); await s.tv.sleep(8000); return { ok: true }; },
      readDeepState: async () => (s.log.includes('prepara') ? s.tv.readDeepState() : { found: false }),
    } : {});
    assert.equal(r.ok, true, r.error);
    assert.deepEqual([s.p.carico.nome, s.p.carico.version_id, s.p.carico.entity_id], ['S', 16, undefined]);
    assert.equal(r.metrics.proprieta_default, true);
    assert.ok(s.log.indexOf('carica') < s.log.indexOf('prepara'), 'il tester si apre solo con una strategia');
    assert.equal(s.p.finalized.length, 1);
  }
  const no = await scena({ studi: [] }).via();
  assert.match(no.error, /^strategy_not_on_chart: .*non è fra quelle salvate.*crea uno script nuovo/);
});

test('un default che TradingView non applica: inputs_not_applied col nome', async () => {
  const s = scena({ valori: { ...DEFAULT, in_1: 'Classic', in_3: 10000 } });
  const r = await s.via({ setInputs: async () => ({ updated_inputs: { in_1: 'Trail' }, missing: [] }) });
  assert.equal(r.classe, 'configurazione');
  assert.match(r.error, /^inputs_not_applied: .*Mode.*Trail/);
  intoccata(s);
});

test('nessuna strategia, due uguali, o in errore: configurazione', async () => {
  const casi = {
    strategy_not_on_chart: { studi: [] },
    strategy_ambiguous: { studi: [{ id: 'a', name: 'S' }, { id: 'b', name: 'S' }] },
    strategy_in_error: { studi: [{ id: 'ent1', name: 'S', error: 'runtime' }] },
  };
  for (const [kind, opzioni] of Object.entries(casi)) {
    const s = scena(opzioni);
    const r = await s.via();
    assert.equal(r.classe, 'configurazione', kind);
    assert.ok(r.error.startsWith(`${kind}: `), r.error);
    assert.deepEqual(scritti(s.log), []);
    intoccata(s);
  }
});

test('strategia in errore perche\' e\' un\'altra versione: si mette quella giusta e si misura', async () => {
  const s = scena({ versione: { ok: false }, carica: true, studi: [{ id: 'ent1', name: 'S', error: 'runtime' }] });
  assert.equal((await s.via()).ok, true);
});

test('gia\' misurata: torna quel risultato, senza toccare TradingView', async () => {
  const s = scena();
  s.misurata();
  const r = await s.via();
  assert.deepEqual([r.ok, r.backtest_id, r.metrics.total_trades], [true, 77, 200]);
  assert.deepEqual(s.log, ['stato', 'backtest']);
});

test('gia\' chiusa senza risultato: il codice resta in testa, ma non si dice che si riprende', async () => {
  const s = scena();
  s.chiudi('report_not_synced: il report non è arrivato');
  const r = await s.via();
  assert.deepEqual([r.ok, r.classe], [false, 'esito']);
  assert.match(r.error, /^report_not_synced: .*lanciane una nuova/);
  assert.deepEqual(s.log, ['stato']);

  const v = scena();
  v.chiudi('unknown_input: X (1)');
  assert.equal((await v.via()).classe, 'configurazione');
  const u = scena({ campagna: { status: 'closed', measure: null } });
  assert.match((await u.via()).error, /^measure_closed: /);
});

test('run rimasta in corso da un tentativo interrotto: torna in coda e si misura quella', async () => {
  const s = scena({ run: 'running' });
  const r = await s.vera();
  assert.equal(r.ok, true, r.error);
  assert.equal(s.log[1], 'in coda', 'prima delle Proprietà, che la piattaforma scrive solo sulle run in coda');
  assert.equal(s.p.finalized.length, 1);
});

test('una ricerca, o nessuna run da fare: ci si ferma prima di TradingView', async () => {
  const ricerca = scena({ campagna: { kind: 'search' } });
  assert.match((await ricerca.via()).error, /^not_a_measure: /);
  assert.deepEqual(ricerca.log, ['stato']);
  const vuota = scena();
  const { campaignState } = vuota.deps.api;
  vuota.deps.api.campaignState = async () => ({ ...await campaignState(), finalists: null, next: { action: 'none' } });
  assert.match((await vuota.via()).error, /^run_not_found: /);
});

test('TradingView non pronta o irraggiungibile: ambiente, la run resta in coda', async () => {
  const casi = {
    window_hidden: { preparaTradingView: async () => ({ ok: false, error: { kind: 'window_hidden', detail: 'nascosta' } }) },
    panel_not_open: { preparaTradingView: async () => ({ ok: false, error: { kind: 'panel_not_open', detail: 'chiuso' } }) },
    symbol_not_applied: { setSymbol: async () => {} },
    period_not_applied: { setCustomPeriod: async () => ({ applied: false, from: null, to: null, error: 'x' }) },
    tradingview_unreachable: { getChartState: async () => { throw new Error('CDP connection failed after 5 attempts: ECONNREFUSED'); } },
  };
  for (const [kind, extra] of Object.entries(casi)) {
    const s = scena({ contesto: { symbol: 'TVC:NDQ', timeframe: '5' }, periodo: { from: '2019-01-01', to: '2020-01-01' } });
    const r = await s.via(extra);
    assert.deepEqual([r.ok, r.classe], [false, 'ambiente'], kind);
    assert.ok(r.error.startsWith(`${kind}: `), r.error);
    assert.match(r.error, /riprendi la campagna/i);
    intoccata(s);
  }
});

test('la piattaforma non risponde, a ogni passo: ambiente; un rifiuto e\' un esito. Mai il corpo della risposta', async () => {
  for (const nome of ['campaignState', 'getProject', 'getRun', 'sendMeasurement']) {
    for (const [stato, classe, codice] of [[503, 'ambiente', 'platform_unreachable'], [403, 'esito', 'platform_rejected']]) {
      const s = scena();
      s.deps.api[nome] = async () => { throw new Error(`GET /x → HTTP ${stato}: <html>corpo</html>`); };
      const r = await s.via();
      assert.equal(r.classe, classe, `${nome} ${stato}`);
      assert.ok(r.error.startsWith(`${codice}: `), r.error);
      assert.doesNotMatch(r.error, /html/);
      intoccata(s);
    }
  }
  const s = scena();
  s.deps.api.sendMeasurement = async () => ({ ok: false, status: 422, message: 'properties obbligatorio' });
  assert.match((await s.via()).error, /^measurement_rejected: .*properties obbligatorio/);
  intoccata(s);
});

test('misura fatta ma stato non riletto: lo dice, e la ripresa restituisce il risultato senza rimisurare', async () => {
  const s = scena();
  const { campaignState } = s.deps.api;
  let n = 0;
  s.deps.api.campaignState = async () => { n += 1; if (n === 2) throw new Error('GET /x → fetch failed'); return campaignState(); };
  const r = await s.via();
  assert.equal(r.classe, 'ambiente');
  assert.equal((await s.via()).backtest_id, 77);
  assert.equal(s.log.filter((x) => x === 'misura').length, 1);
});

test('nessuna Proprieta\' leggibile: configurazione, senza misurare', async () => {
  const s = scena({ valori: { in_0: 2, in_1: 'Trail' } });
  const r = await s.via();
  assert.match(r.error, /^strategy_properties_unreadable: /);
  assert.equal(r.classe, 'configurazione');
  intoccata(s);
});

// ── Con bt_grind vero ────────────────────────────────────────────────────────────────────────────

test('dal vivo finto: i numeri salvati sono dei default, non di cio\' che c\'era sul grafico', async () => {
  // Stesso mercato, timeframe e periodo di prima, e il banner «obsoleto» in ritardo: bt_grind non cambia
  // niente, vede il tester fermo e, senza una prova, prenderebbe il report degli input di prima.
  const s = scena();
  const { setInputs } = s.tv;
  s.tv.setInputs = (n) => { Object.assign(s.tv.stato.inputs, n); const t0 = s.tv.now(); s.tv.arriva = () => { if (s.tv.now() - t0 >= 4000) { s.tv.arriva = null; s.tv.stato.inputs.in_0 = null; setInputs(n); } }; };
  s.deps.sleep = async (ms) => { await s.tv.sleep(ms); s.tv.arriva?.(); };
  const r = await s.vera();
  assert.equal(r.ok, true, r.error);
  assert.equal(s.p.finalized[0].total_trades, s.tv.metricheDi(P, { in_0: 2 }).total_trades);
  assert.equal(s.p.finalized[0].inputs.Stop, 2);
  assert.equal(s.segni.size, 0);
});

test('dal vivo finto: con una configurazione per nome vince quella, il resto sta ai default', async () => {
  const s = scena({ valori: { in_0: 5, in_1: 'Classic', in_2: 1, in_3: 10000 }, config: [{ name: 'Stop', position: 1, value: 3 }], contesto: { symbol: 'TVC:NDQ', timeframe: '15' } });
  const r = await s.vera();
  assert.equal(r.ok, true, r.error);
  assert.deepEqual([s.p.finalized[0].inputs.Stop, s.p.finalized[0].inputs.Mode], [3, 'Trail']);
  assert.equal(s.p.finalized[0].total_trades, s.tv.metricheDi(P, { in_0: 3 }).total_trades);
});

test('dal vivo finto: un input che non muove il report non ferma la misura', async () => {
  const s = scena();
  s.tv.setInputs = (n) => { Object.assign(s.tv.stato.inputs, n); };
  assert.equal((await s.vera()).ok, true);
});

test('dal vivo finto: fermo a meta\' dei default, la ripresa pretende un report nuovo', async () => {
  const s = scena();
  const r = await s.vera({ readDeepState: async () => { if (scritti(s.log).length) throw new Error('CDP caduto'); return s.tv.readDeepState(); } });
  assert.deepEqual([r.ok, r.classe], [false, 'ambiente']);
  assert.equal(s.segni.size, 1);
  const seconda = await s.vera();
  assert.equal(seconda.ok, true, seconda.error);
  assert.equal(s.p.finalized[0].total_trades, s.tv.metricheDi(P, { in_0: 2 }).total_trades);
});

test('dal vivo finto: modello del tester non leggibile, valgono banner e numeri; numeri fermi dopo un cambio di mercato no', async () => {
  const cieco = { readDeepState: async () => ({ found: false }) };
  const s = scena({ periodo: { from: '2019-01-01', to: '2020-01-01' } });
  const r = await s.vera(cieco);
  assert.equal(r.ok, true, r.error);
  assert.equal(s.p.finalized[0].total_trades, s.tv.metricheDi(P, { in_0: 2 }).total_trades);

  const fermo = scena({ periodo: { from: '2019-01-01', to: '2020-01-01' } });
  const m = fermo.tv.metricheMostrate();
  const f = await fermo.vera({ ...cieco, readPanelMetrics: async () => ({ success: true, source: 'panel', metrics: m }) });
  assert.match(f.error, /^stale_metrics: /);
  intoccata(fermo);
});

test('dal vivo finto: TradingView rifiuta durante la misura → ambiente e in coda; oltre il tetto la campagna e\' chiusa', async () => {
  const s = scena({ valori: { ...DEFAULT, in_3: 10000 }, config: [{ name: 'Stop', position: 1, value: 3 }] });
  s.tv.rifiuta('not_allowed');
  const r = await s.vera();
  assert.deepEqual([r.classe, s.p.run.status], ['ambiente', 'pending']);
  assert.match(r.error, /^deep_backtest_error: .*Riavvia TradingView.*riprendi la campagna/i);

  const oltre = scena({ valori: { ...DEFAULT, in_3: 10000 }, config: [{ name: 'Stop', position: 1, value: 3 }] });
  oltre.p.run.attempts = 1;
  oltre.tv.rifiuta('not_allowed');
  const c = await oltre.vera();
  assert.equal(c.classe, 'esito');
  assert.match(c.error, /^deep_backtest_error: .*lanciane una nuova/);
});

test('dal vivo finto: zero trade e\' un esito', async () => {
  const s = scena({ valori: { ...DEFAULT, in_3: 10000 } });
  const r = await s.vera({ readPanelMetrics: async () => ({ success: true, source: 'panel', metrics: { net_profit: 0, total_trades: 0 } }) });
  assert.equal(r.classe, 'esito');
  assert.match(r.error, /^zero_trades: .*nessun trade/);
});

// ── Pezzi ────────────────────────────────────────────────────────────────────────────────────────

test('leggiDefault: esegue nella pagina, salta i valori che non sono semplici, null se non si legge', async () => {
  const studio = {
    _study: { metaInfo: () => ({ inputs: [{ id: 'text', defval: 'SORGENTE' }, { id: 'in_0', defval: 2 }, { id: 'in_1', defval: null }, { id: 'in_2', defval: '' }, { id: 'in_3' }] }) },
    getInputValues: () => [{ id: 'text', value: 'SORGENTE' }, { id: 'in_0', value: 5 }, { id: 'in_2', value: 'D' }],
  };
  const window = { TradingViewApi: { _activeChartWidgetWV: { value: () => ({ getStudyById: (id) => (id === 'e' ? studio : null) }) } } };
  const evaluate = async (js) => new Function('window', `return (${js.trim()})`)(window);
  assert.deepEqual(await leggiDefault('e', { evaluate }), { in_0: { def: 2, val: 5 }, in_1: {}, in_2: { def: '', val: 'D' }, in_3: {} });
  assert.equal(await leggiDefault('x', { evaluate }), null);
});

test('le due irraggiungibilita\' sono ambiente', () => {
  for (const k of ['tradingview_unreachable', 'platform_unreachable']) assert.equal(classeErrore(k), 'ambiente');
});

test('client: Proprieta\' con l\'esito del server, progetto per id', async () => {
  const chiamate = [];
  const api = makeApi({ base: 'https://a.test', token: 'T', fetchImpl: async (url, o) => {
    chiamate.push([o.method, url, o.body]);
    return o.method === 'GET' ? { ok: true, status: 200, json: async () => ({ data: { name: 'S' } }) }
      : { ok: false, status: 409, text: async () => '{"message":"chiusa","reason_code":"measure_closed"}' };
  } });
  assert.equal((await api.getProject(4)).name, 'S');
  const r = await api.sendMeasurement(3, { 'Margin Long': 1 });
  assert.deepEqual([r.ok, r.reason_code], [false, 'measure_closed']);
  assert.deepEqual(chiamate, [['GET', 'https://a.test/api/v1/projects/4', undefined], ['POST', 'https://a.test/api/v1/campaigns/3/measurement', '{"properties":{"Margin Long":1}}']]);
});

// ── Giro di correzioni 1 ─────────────────────────────────────────────────────────────────────────

test('dal vivo finto: stesso ticker su un\'altra borsa → si passa a quella della campagna', async () => {
  const s = scena({ contesto: { symbol: 'FX:DJI', timeframe: '5' } });
  const r = await s.vera();
  assert.equal(r.ok, true, r.error);
  assert.equal(s.p.symbol, 'TVC:DJI');
  const f = scena({ contesto: { symbol: 'FX:DJI', timeframe: '5' } });
  const fermo = await f.vera({ setSymbol: async () => {} });
  assert.match(fermo.error, /^symbol_not_applied: /);
  intoccata(f);
});

test('dal vivo finto: TradingView cade a misura iniziata → in coda, ambiente, e la ripresa riesce', async () => {
  const s = scena();
  const r = await s.vera({ captureScreenshot: async () => { assert.equal(s.p.run.status, 'running'); throw new Error('WebSocket connection closed'); } });
  assert.equal(r.classe, 'ambiente');
  assert.match(r.error, /^tradingview_unreachable: .*riprendi la campagna/);
  intoccata(s);
  assert.equal((await s.vera()).ok, true);
  assert.equal(s.p.finalized.length, 1);
});

test('dal vivo finto: finalize riuscito e risposta persa → il risultato, un backtest solo', async () => {
  const s = scena();
  const { finalize } = s.deps.api;
  s.deps.api.finalize = async (...a) => { await finalize(...a); throw new Error('POST /x → fetch failed'); };
  const r = await s.vera();
  assert.deepEqual([r.ok, r.backtest_id, s.p.finalized.length], [true, 77, 1]);
});

test('causa non riconosciuta a campagna aperta: ambiente, si riprende', async () => {
  const pagina = scena();
  const r = await pagina.via({ elencoStudi: async () => { throw new Error('JS evaluation error: TypeError: x is undefined'); } });
  assert.equal(r.classe, 'ambiente');
  assert.match(r.error, /^runtime_error: .*riprendi la campagna/);
  intoccata(pagina);
  const lista = await scena().via({ elencoStudi: async () => null });
  assert.deepEqual([lista.classe, lista.error.split(':')[0]], ['ambiente', 'tradingview_unreachable']);
  // bt_grind salta una run che non riesce a leggere: nessuna riga, nessun fermo.
  const saltata = scena();
  const s = await saltata.via({ grindSession: async () => ({ rows: [], stopped_reason: null }) });
  assert.deepEqual([s.classe, s.error.split(':')[0]], ['ambiente', 'not_measured']);
});

// ── Giro di correzioni 2 ─────────────────────────────────────────────────────────────────────────

test('dal vivo finto: titolo diverso dal nome del progetto ma codice della versione → si misura quella', async () => {
  const s = scena({ studi: [{ id: 'ent1', name: 'Nome vecchio' }] });
  const r = await s.vera();
  assert.equal(r.ok, true, r.error);
  assert.ok(!s.log.includes('carica'));
});

test('titolo diverso e codice non controllabile: ambiente, col rimedio', async () => {
  const s = scena({ studi: [{ id: 'ent1', name: 'Altra' }], versione: { ok: null, motivo: 'la piattaforma non ha dato il codice: HTTP 503' } });
  const r = await s.via();
  assert.equal(r.classe, 'ambiente');
  assert.match(r.error, /^version_unverified: .*«Altra».*toglila.*HTTP 503/);
  intoccata(s);
});

test('grafico vuoto e guasto di passaggio: ambiente, senza consigliare di creare uno script', async () => {
  for (const [esito, codice] of [[{ motivo: 'nessuna risposta in tempo' }, 'version_not_loaded'], [{ motivo: 'HTTP 503', guasto: 'platform_unreachable' }, 'platform_unreachable']]) {
    const s = scena({ studi: [] });
    const r = await s.via({ caricaVersione: async () => ({ ok: false, ...esito }) });
    assert.deepEqual([r.classe, r.error.split(':')[0]], ['ambiente', codice]);
    assert.match(r.error, /Se si ripete: .*crea uno script nuovo/);
    assert.doesNotMatch(r.error, /Cosa fare|Non riesco a parlare|togli dal grafico/);
    assert.ok(r.error.includes(esito.motivo));
    intoccata(s);
  }
});

test('pagina ricaricata prima della misura: ambiente, non un input da correggere', async () => {
  const s = scena({ defval: null });
  const r = await s.via({ guastoPagina: async () => ({ kind: 'tradingview_unreachable', detail: 'x' }) });
  assert.deepEqual([r.classe, r.error.split(':')[0]], ['ambiente', 'tradingview_unreachable']);
  assert.match((await scena({ defval: null }).via({ guastoPagina: async () => null })).error, /^strategy_default_unreadable/);
  // Un rifiuto che non dipende dalla pagina resta il suo.
  const altra = scena({ campagna: { kind: 'research' } });
  assert.match((await altra.via({ guastoPagina: async () => ({ kind: 'tradingview_unreachable', detail: 'x' }) })).error, /^not_a_measure/);
});

test('account in uso altrove: si ferma prima di aggiungere o preparare qualcosa, e a meta\' da\' il motivo vero', async () => {
  const guasto = { kind: 'session_disconnected', detail: 'L\'account TradingView è in uso su un altro dispositivo' };
  const s = scena({ studi: [], carica: true });
  const r = await s.via({ guastoPagina: async () => guasto });
  assert.equal(r.classe, 'ambiente');
  assert.match(r.error, /^session_disconnected: .*altro dispositivo.*riprendi la campagna/);
  assert.ok(!s.log.includes('carica') && !s.log.includes('prepara'));
  intoccata(s);

  // Presa mentre la versione si carica: niente consiglio di creare uno script.
  const m = scena({ versione: { ok: false } });
  const { caricaVersione } = m.deps;
  let preso = false;
  const q = await m.via({ guastoPagina: async () => (preso ? guasto : null), caricaVersione: async (a) => { preso = true; return caricaVersione(a); } });
  assert.deepEqual([q.classe, q.error.split(':')[0]], ['ambiente', 'session_disconnected']);
  assert.doesNotMatch(q.error, /script nuovo/);
  intoccata(m);
});

test('altra versione sul grafico e guasto di passaggio nel caricare la giusta: ambiente, si riprende', async () => {
  for (const [esito, codice] of [[{ motivo: 'nessuna risposta in tempo' }, 'version_not_loaded'], [{ motivo: 'HTTP 503', guasto: 'platform_unreachable' }, 'platform_unreachable']]) {
    const s = scena({ versione: { ok: false } });
    const r = await s.via({ caricaVersione: async () => ({ ok: false, ...esito }) });
    assert.deepEqual([r.classe, r.error.split(':')[0]], ['ambiente', codice]);
    assert.ok(r.error.includes(esito.motivo));
    assert.match(r.error, /riprendi la campagna/);
    assert.match(r.error, /Se si ripete: /);
    assert.doesNotMatch(r.error, /Non riesco a parlare/);
    assert.deepEqual(scritti(s.log), []);
    intoccata(s);
  }
});

test('grafico vuoto e versione salvata in errore: configurazione col motivo vero, non un guasto da riprendere', async () => {
  const s = scena({ studi: [] });
  const r = await s.via({ caricaVersione: async () => ({ ok: false, definitivo: 'study_runtime_error', motivo: 'la versione 2.0 è in errore su TradingView: "Division by zero"', rimedio: 'Cosa fare: correggi il codice' }) });
  assert.equal(r.classe, 'configurazione');
  assert.match(r.error, /^study_runtime_error: .*Division by zero.*correggi il codice/);
  assert.doesNotMatch(r.error, /script nuovo/);
  intoccata(s);
});

test('dal vivo finto: account preso altrove subito prima di salvare → niente backtest, si riprende', async () => {
  const s = scena();
  let scattato = false;
  const { captureScreenshot } = s.deps;
  const r = await s.vera({
    captureScreenshot: async (a) => { scattato = true; return captureScreenshot(a); },
    guastoPagina: async () => (scattato ? { kind: 'session_disconnected', detail: 'in uso altrove' } : null),
  });
  assert.deepEqual([r.classe, r.error.split(':')[0], s.p.finalized.length], ['ambiente', 'session_disconnected', 0]);
  intoccata(s);
});

test('codice della versione non visibile: configurazione, col motivo vero', async () => {
  const s = scena({ studi: [] });
  const r = await s.via({ caricaVersione: async () => ({ ok: false, definitivo: 'version_code_unavailable', motivo: 'questo utente non può vedere il codice', rimedio: 'Cosa fare: chiedi' }) });
  assert.equal(r.classe, 'configurazione');
  assert.match(r.error, /^version_code_unavailable: .*non può vedere/);
});

test('Proprieta\' del codice messe da una chiamata fermata prima: la ripresa lo dice ancora, finche\' non cambiano', async () => {
  const banco = async () => {
    const s = scena({ studi: [], carica: true });
    const segni = new Map();
    s.deps.segnoProprieta = { leggi: async (id) => segni.get(id), metti: async (id, x) => { segni.set(id, x); }, togli: async (id) => { segni.delete(id); } };
    const ferma = await s.via({ ensureVisibleFor: async () => ({ found: true, visible: false }) });
    assert.equal(ferma.ok, false);
    return { s, segni };
  };
  // Fermata ancora prima, mentre si apre il pannello.
  const presto = scena({ studi: [], carica: true });
  let segno = null;
  presto.deps.segnoProprieta = { leggi: async () => undefined, metti: async (id) => { segno = id; }, togli: async () => {} };
  await presto.via({ preparaTradingView: async () => ({ ok: false, error: { kind: 'panel_not_open', detail: 'x' } }) });
  assert.equal(segno, 'ent2');

  const { s, segni } = await banco();
  const r = await s.via();
  assert.deepEqual([r.ok, r.metrics.proprieta_default, segni.size], [true, true, 0]);

  const cambiate = await banco();
  cambiate.s.tv.stato.inputs.in_3 = 5000;
  const q = await cambiate.s.via();
  assert.deepEqual([q.ok, 'proprieta_default' in q.metrics], [true, false]);
});

test('strategia nascosta: accesa per misurare e rimessa com\'era, anche se ci si ferma', async () => {
  for (const [extra, ok] of [[{}, true], [{ leggiDefault: async () => null }, false]]) {
    const s = scena();
    const visti = [];
    const r = await s.via({ ...extra, ensureVisibleFor: async () => ({ found: true, wasHidden: true, visible: true }), setStrategyVisibility: async (id, v) => { visti.push([id, v]); return true; } });
    assert.deepEqual([r.ok, visti], [ok, [['ent1', false]]]);
  }
  const s = scena();
  const visti = [];
  await s.via({ setStrategyVisibility: async (id, v) => { visti.push([id, v]); } });
  assert.deepEqual(visti, []);
});
