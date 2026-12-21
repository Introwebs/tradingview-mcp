/**
 * Una versione caricata, la misura che si ferma prima del suo primo report, e la chiamata dopo: trova gia'
 * la versione giusta sul grafico e il tester ancora coi numeri di quella vecchia. Non deve prenderli.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { grindSession } from '../src/core/backtest.js';
import { applyBacktest } from '../src/core/btApply.js';
import { eseguiFase } from '../src/core/btFase.js';
import { versioneDaProvare } from '../src/core/btDeep.js';
import { creaTesterFinto } from './helpers/testerFinto.js';
import { banco, STATO } from './helpers/bancoFase.js';

const P = { from: '2020-01-01', to: '2023-12-08' };
const VERSIONE = { id: 16, version_number: '1.6.0' };
// I numeri dicono di quale versione sono: 300 trade la vecchia, 200 la nuova.
const metriche = (p, i) => ({
  net_profit: i.ver * 1000, net_profit_percent: 0.01, max_drawdown: 10, max_drawdown_percent: 0.005,
  profit_factor: 1.5, total_trades: i.ver * 100, percent_profitable: 0.5,
});

/** Un grafico col tester esteso finto e il segno in memoria. Fra una chiamata e l'altra resta com'e'. */
function scena({ ritardo = Infinity, leggibile = true } = {}) {
  const tv = creaTesterFinto({ periodo: P, inputs: { in_0: 2, in_40: 10000, ver: 3 }, durataMs: 5000, requestIdIniziale: 7, metriche });
  const segni = new Map();
  const sc = { tv, segni, entity: 'ent1', leggibile, finalized: [] };
  const run = () => ({ id: 1, symbol: 'TVC:DJI', timeframe: '5', period_start: P.from, period_end: P.to, input_set: { in_0: 2 }, label: 'a', attempts: 0, expected_version: VERSIONE });
  const bt = { id: 263, strategy_name: 'S', symbol: 'TVC:DJI', timeframe: '5', period_start: P.from, period_end: P.to, inputs: { 'Risk/Reward': 2 }, applied_inputs: null, extra_metrics: { properties: { 'Initial Capital': 10000 } }, total_trades: 200, net_profit: 2000, project_version: VERSIONE };
  sc.deps = (extra = {}) => {
    const coda = [run()];
    return {
      api: {
        nextRun: async () => coda.shift() ?? null, markRunning: async () => ({}), markFailed: async () => ({}), reclaimRun: async () => ({}), listRuns: async () => [],
        stageEquity: async () => ({}), finalize: async (id, payload) => { sc.finalized.push(payload.total_trades); return { data: { id: 1 } }; },
        progress: async () => null, getBacktest: async () => bt,
      },
      segnoReport: {
        leggi: async (id) => (segni.has(id) ? segni.get(id) : undefined),
        metti: async (id, r) => { segni.set(id, r ?? null); }, togli: async (id) => { segni.delete(id); },
      },
      verificaVersione: async () => ({ ok: sc.entity === 'ent2', script_id: 'USER;a', tv_version: '3.0' }),
      caricaVersione: async (a) => { segni.set('ent2', a.riferimento ?? null); sc.entity = 'ent2'; tv.cambiaVersione(2, ritardo); return { ok: true, entity_id: 'ent2', tv_version: '2.0' }; },
      setInputs: async ({ inputs }) => { tv.setInputs(inputs); return { updated_inputs: inputs, missing: [] }; },
      readInputValues: async () => ({ ...tv.stato.inputs }),
      readInputsInfo: async () => [{ id: 'in_0', name: 'Risk/Reward', type: 'float', group: 'Ingressi' }, { id: 'in_40', name: 'Initial Capital', type: 'float', group: null }],
      readPanelMetrics: async () => ({ success: true, source: 'panel', metrics: tv.metricheMostrate() }),
      readReportFor: async () => ({ success: true, metrics: tv.metricheMostrate() }),
      readStrategyLoading: async () => tv.strategiaInCaricamento(), readStudyStatus: async () => ({ ok: true, type: 0, error: null }),
      readPeriodReport: async () => ({ found: false, error: 'stub' }), readCommissionFor: async () => ({ success: false }),
      ensureTesterPanel: async () => ({ ok: true }), ensureVisibleFor: async () => ({ found: true, wasHidden: false, visible: true }), setStrategyVisibility: async () => true,
      getChartState: async () => ({ symbol: 'TVC:DJI', resolution: '5', studies: [{ id: sc.entity, name: 'S' }] }),
      setSymbol: async () => {}, setTimeframe: async () => {},
      readTestPeriod: async () => ({ label: 'p', ...tv.stato.periodo }),
      setCustomPeriod: async (from, to) => { tv.setPeriodo({ from, to }); return { applied: true, label: 'p', from, to }; },
      captureScreenshot: async () => ({ file_path: '/tmp/shot.png' }), setPanelMaximized: async () => ({ ok: true, prima: 'normal' }),
      aggiornaReportSeObsoleto: async () => tv.cliccaAggiorna(),
      attendiReportAggiornato: async () => { await tv.sleep(500); return { aggiornato: true, click: tv.cliccaAggiorna().cliccato ? 1 : 0 }; },
      readDeepState: async () => (sc.leggibile ? tv.readDeepState() : { found: false }), reportObsoleto: async () => tv.reportObsoleto(),
      sleep: tv.sleep, now: tv.now, ...extra,
    };
  };
  sc.grind = (extra) => grindSession({ session_id: 36, entity_id: sc.entity, recalc_start_grace_ms: 20 }, sc.deps(extra));
  sc.apply = (extra) => applyBacktest({ backtest_id: 263 }, sc.deps(extra));
  sc.fase = () => {
    const b = banco({ stato: { ...STATO, timeframe: '5', boundaries: { 'TVC:DJI': { search_from: P.from, search_until: P.to } }, working_config: [{ name: 'Risk/Reward', position: 1, value: 2 }] }, metricsSeq: [metriche(P, { ver: 1 })] });
    const { api, ...tvDeps } = sc.deps();
    return eseguiFase({ campaign_id: 3, type: 'base', trials: [{}], entity_id: sc.entity, recalc_start_grace_ms: 20 }, { ...b.deps, ...tvDeps, api: b.deps.api }).then((out) => ({ out, righe: b.visto.inviate.flatMap((x) => x.rows) }));
  };
  return sc;
}

const nonSincronizzato = (out) => (out.stopped_reason ?? out.error)?.kind;

test('bt_grind: carico → report_not_synced → la seconda chiamata pretende una richiesta nuova e non registra i numeri vecchi', async () => {
  const sc = scena();
  assert.equal(nonSincronizzato(await sc.grind()), 'report_not_synced');
  const seconda = await sc.grind();
  assert.equal(nonSincronizzato(seconda), 'report_not_synced');
  assert.match(seconda.stopped_reason.detail, /Aggiorna report.*togli la strategia dal grafico e rimettila/);
  assert.deepEqual(sc.finalized, []);

  // Il rimedio del messaggio: un ricalcolo vero, anche fatto a mano fra una chiamata e l'altra, basta.
  sc.tv.cambiaVersione(2, 0);
  await sc.tv.sleep(8000);
  const terza = await sc.grind();
  assert.deepEqual([terza.stopped_reason, sc.finalized, sc.segni.size], [null, [200], 0]);

  // Da li' in poi e' una chiamata normale: nessuna richiesta pretesa.
  const richieste = sc.tv.stato.requestId;
  const t0 = sc.tv.now();
  assert.equal((await sc.grind()).stopped_reason, null);
  assert.deepEqual([sc.finalized, sc.tv.stato.requestId], [[200, 200], richieste]);
  assert.ok(sc.tv.now() - t0 < 8000, `chiamata normale in ${sc.tv.now() - t0} ms`);
});

test('bt_apply: stessa sequenza, e un fermo prima del report (pannello, periodo, eccezione) non fa perdere il segno', async () => {
  const fermi = {
    report_not_synced: {},
    panel_not_open: { preparaTradingView: (() => { let n = 0; return async () => (++n === 1 ? { ok: true } : { ok: false, error: { kind: 'panel_not_open', detail: 'chiuso' } }); })() },
    period_not_applied: { readTestPeriod: async () => ({ label: 'x', from: '2001-01-01', to: '2002-01-01' }), setCustomPeriod: async () => ({ applied: false, from: null, to: null, error: 'x' }) },
    eccezione: { ensureVisibleFor: async () => { throw new Error('CDP'); } },
  };
  for (const [nome, extra] of Object.entries(fermi)) {
    const sc = scena();
    if (nome === 'eccezione') await assert.rejects(sc.apply(extra), /CDP/);
    else assert.equal(nonSincronizzato(await sc.apply(extra)), nome);
    const seconda = await sc.apply();
    assert.deepEqual([seconda.ok, nonSincronizzato(seconda), 'metrics' in seconda], [false, 'report_not_synced', false], nome);
    // Il segno vale per ogni strumento, non solo per quello che ha caricato.
    assert.equal(nonSincronizzato(await sc.grind()), 'report_not_synced', nome);
    sc.tv.cambiaVersione(2, 0);
    const terza = await sc.apply();
    assert.deepEqual([terza.ok, terza.metrics?.total_trades, sc.segni.size], [true, 200, 0], nome);
  }
});

test('bt_grind: fermi prima del report (periodo, eccezione dopo il carico) → la chiamata dopo pretende la richiesta', async () => {
  const sc = scena();
  assert.equal(nonSincronizzato(await sc.grind({ readTestPeriod: async () => ({ label: 'x', from: '2001-01-01', to: '2002-01-01' }), setCustomPeriod: async () => ({ applied: false, from: null, to: null, error: 'x' }) })), 'period_not_applied');
  assert.equal(nonSincronizzato(await sc.grind()), 'report_not_synced');

  const ecc = scena();
  let n = 0;
  await assert.rejects(ecc.grind({ ensureVisibleFor: async () => { n += 1; if (n === 2) throw new Error('CDP'); return { found: true, wasHidden: false, visible: true }; } }), /CDP/);
  assert.equal(nonSincronizzato(await ecc.grind()), 'report_not_synced');
  assert.deepEqual([...sc.finalized, ...ecc.finalized], []);
});

test('bt_phase onora il segno lasciato da bt_grind; senza segno misura come sempre', async () => {
  const sc = scena();
  await sc.grind();
  const { out, righe } = await sc.fase();
  assert.equal(nonSincronizzato(out), 'report_not_synced');
  assert.deepEqual(righe.map((r) => r.status), ['failed']);
  sc.tv.cambiaVersione(2, 0);
  const dopo = await sc.fase();
  assert.deepEqual([dopo.righe.map((r) => r.metrics?.total_trades), sc.segni.size], [[200], 0]);
  assert.deepEqual((await sc.fase()).righe.map((r) => r.status), ['measured']);
});

test('strategia tolta e rimessa: altro id, il segno di prima non vale', async () => {
  const sc = scena();
  await sc.grind();
  sc.tv.cambiaVersione(2, 0);
  await sc.tv.sleep(8000);
  sc.entity = 'ent3';
  const out = await sc.grind({ verificaVersione: async () => ({ ok: true }) });
  assert.deepEqual([out.stopped_reason, sc.finalized, sc.segni.has('ent3')], [null, [200], false]);
});

test('riferimento non leggibile al carico: la stessa chiamata resta sulle attese di prima, la successiva pretende la richiesta', async () => {
  const sc = scena({ leggibile: false });
  assert.equal(nonSincronizzato(await sc.grind({ readTestPeriod: async () => ({ label: 'x', from: '2001-01-01', to: '2002-01-01' }), setCustomPeriod: async () => ({ applied: false, from: null, to: null, error: 'x' }) })), 'period_not_applied');
  assert.equal(sc.segni.get('ent2'), null);
  sc.leggibile = true;
  assert.equal(nonSincronizzato(await sc.grind()), 'report_not_synced');
  sc.tv.cambiaVersione(2, 0);
  await sc.tv.sleep(8000);
  assert.equal((await sc.grind()).stopped_reason, null);
  assert.deepEqual(sc.finalized, [200]);

  // Modello mai leggibile: il giro si chiude come prima e il segno non resta per sempre.
  const cieco = scena({ leggibile: false, ritardo: 0 });
  assert.equal((await cieco.grind()).stopped_reason, null);
  assert.equal(cieco.segni.size, 0);
});

test('versioneDaProvare: rifiuto vecchio e contatore ripartito non bloccano il rilancio', async () => {
  const prova = async (segnato, stato) => {
    const segni = new Map(segnato === undefined ? [] : [['e', segnato]]);
    const segno = { leggi: async (id) => (segni.has(id) ? segni.get(id) : undefined), metti: async (id, r) => { segni.set(id, r); } };
    return [await versioneDaProvare({ entity_id: 'e', segno, readDeepState: async () => ({ found: true, deep: true, error: null, ...stato }), sleep: async () => {} }), segni.get('e')];
  };
  assert.deepEqual(await prova(undefined, { status: 2, requestId: 9 }), [undefined, undefined]);
  assert.deepEqual(await prova(7, { status: 2, requestId: 9 }), [7, 7]);
  assert.deepEqual(await prova(7, { status: 3, requestId: 9 }), [9, 7]);
  assert.deepEqual(await prova(7, { status: 2, requestId: 2 }), [0, 7]);
  assert.deepEqual(await prova(null, { status: 2, requestId: 9 }), [9, 9]);
  assert.deepEqual(await prova(7, { found: false }), [7, 7]);
});
