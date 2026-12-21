import { test } from 'node:test';
import assert from 'node:assert/strict';
import { grindSession } from '../src/core/backtest.js';
import vm from 'node:vm';
import { classeErrore, tettoTentativi } from '../src/core/btErrori.js';
import { stessoMercato } from '../src/core/btProva.js';
import { guastoPagina, causaVera } from '../src/core/btPagina.js';

function makeDeps({ runs, metricsSeq, metricheFerme = false }) {
  const queue = [...runs];
  const finalized = [];
  const seen = { reportIds: [], loadingIds: [], refreshChiamato: 0, maximize: [], progress: [] };
  // `call` NON avanza piu' a ogni lettura: un motore non cambia risultato perche' lo guardi, e
  // quella finzione mascherava il difetto vero (il report obsoleto che non si ricalcola). Avanza
  // quando cambia qualcosa: input, symbol, timeframe, periodo. Chi vuole simulare metriche che si
  // muovono DURANTE il ricalcolo sovrascrive readReportFor.
  let call = 0;
  // Esaurita la sequenza NON si ripete l'ultimo valore: ripeterlo simula un pannello fermo, che e'
  // il difetto del 2026-08-11 (report obsoleto mai aggiornato), e faceva passare per scenari neutri
  // dei test che stavano descrivendo un bug. Chi vuole le metriche immobili passa `metricheFerme`.
  const metricaCorrente = () => {
    if (call < metricsSeq.length) return metricsSeq[call];
    const ultimo = metricsSeq[metricsSeq.length - 1];
    return metricheFerme ? ultimo : { ...ultimo, net_profit: 100000 + call };
  };
  // Il chart finto tiene davvero lo stato degli input: se non lo facesse, il readback di
  // grindSession vedrebbe valori diversi da quelli richiesti e ogni run finirebbe in
  // readback_mismatch. È esattamente il controllo che vogliamo esercitare.
  let applied = { in_0: 1, in_40: 10000 };
  // Il motore finto: applicare input accende il ricalcolo per una lettura, come TradingView.
  let loadingPending = false;
  const chart = { symbol: 'EURUSD', resolution: '15', periodo: { label: 'Storico completo', from: null, to: null } };
  return {
    finalized,
    seen,
    chart,
    deps: {
      api: {
        nextRun: async () => queue.shift() ?? null,
        markRunning: async () => ({}),
        markFailed: async () => ({}),
        stageEquity: async () => ({}),
        finalize: async (runId, payload) => { finalized.push({ runId, payload }); return { data: { id: runId * 10 } }; },
        progress: async (_cmd, msg) => { seen.progress.push(String(msg)); return null; },
      },
      setInputs: async ({ inputs }) => { applied = { ...applied, ...inputs }; loadingPending = true; call += 1; return { updated_inputs: inputs, missing: [] }; },
      readReportFor: async (id) => {
        seen.reportIds.push(id);
        return { success: true, metrics: metricaCorrente() };
      },
      readStrategyLoading: async (id) => {
        seen.loadingIds.push(id);
        if (loadingPending) { loadingPending = false; return true; }
        return false;
      },
      ensureTesterPanel: async () => ({ ok: true, altezza: 400 }),
      // Col periodo di test personalizzato TradingView non ricalcola da solo: marca il report
      // obsoleto e aspetta il pulsante "Aggiorna report". Lo stub registra se il grind lo cerca.
      aggiornaReportSeObsoleto: async () => { seen.refreshChiamato = (seen.refreshChiamato || 0) + 1; return { obsoleto: false, cliccato: false }; },
      // Segnale AUTORITATIVO: TradingView dichiara il report attuale. Di default si assume di si',
      // cosi' i test descrivono il caso sano; chi vuole il banner che non se ne va lo sovrascrive.
      attendiReportAggiornato: async () => { seen.refreshChiamato = (seen.refreshChiamato || 0) + 1; return { aggiornato: true, click: 0 }; },
      ensureVisibleFor: async () => ({ found: true, wasHidden: false, visible: true }),
      // Lo stato dello studio: sano per default, come ogni altra dep di questo harness.
      // Senza questo stub la guardia di grindSession chiamerebbe la dep VERA e ogni test
      // proverebbe a connettersi a TradingView. Chi vuole lo studio rotto lo sovrascrive.
      readStudyStatus: async () => ({ ok: true, type: 0, error: null }),
      // Il modello del backtest esteso: non leggibile per default, cosi' questi test esercitano le
      // attese di prima (banner e numeri). Senza stub il grind chiamerebbe la dep VERA e proverebbe a
      // connettersi a TradingView. Il percorso sincronizzato ha i suoi test in bt_grind_esteso.test.js.
      readDeepState: async () => ({ found: false }),
      reportObsoleto: async () => false,
      setStrategyVisibility: async () => true,
      // Chart finto: tiene davvero symbol/timeframe/periodo, cosi' le verifiche di
      // applicaContestoRun esercitano il comportamento vero invece di passare a vuoto.
      getChartState: async () => ({ symbol: chart.symbol, resolution: chart.resolution }),
      setSymbol: async ({ symbol }) => { chart.symbol = symbol; call += 1; return { success: true }; },
      setTimeframe: async ({ timeframe }) => { chart.resolution = String(timeframe); call += 1; return { success: true }; },
      readTestPeriod: async () => ({ ...chart.periodo }),
      setCustomPeriod: async (from, to) => {
        chart.periodo = { label: `${from} — ${to}`, from, to };
        call += 1;
        return { applied: true, ...chart.periodo };
      },
      // Il pannello finto serve le stesse metriche dell'API: le run che dichiarano un periodo
      // leggono SOLO da qui, quindi senza di lui fallirebbero (ed e' il comportamento voluto).
      // Il pannello SBIRCIA la stessa metrica dell'API senza far avanzare la sequenza: cosi' le
      // due fonti concordano e i test restano leggibili. Chi vuole esercitare la divergenza
      // (periodo ristretto) sovrascrive questa dep.
      readPanelMetrics: async () => ({ success: true, source: 'panel', metrics: metricaCorrente() }),
      // Il report React del periodo: assente di default, come su una build TV che non lo espone.
      // Senza stub il grind chiamerebbe la dep VERA e proverebbe a connettersi a TradingView.
      readPeriodReport: async () => ({ found: false, error: 'stub: report non disponibile' }),
      captureScreenshot: async () => { seen.maximize.push('scatto'); return { file_path: '/tmp/shot.png' }; },
      // Il pannello finto parte da 'normal', come dopo ensureTesterPanel. Si registra la SEQUENZA e
      // non il conteggio: se lo scatto non cade FRA la massimizzazione e il ripristino, l'immagine
      // e' comunque quella piccola — ed e' esattamente il difetto da cui nasce questo stub.
      setPanelMaximized: async (m) => {
        seen.maximize.push(m ? 'max' : 'normal');
        return { ok: true, prima: m ? 'normal' : 'maximized', mode: m ? 'maximized' : 'normal' };
      },
      readInputsInfo: async () => ([
        { id: 'in_0', name: 'Risk/Reward', type: 'float', group: 'Ingressi' },
        { id: 'in_40', name: 'Initial Capital', type: 'float', group: null },
      ]),
      readInputValues: async () => ({ ...applied }),
      sleep: async () => {},
    },
  };
}

const M = (over = {}) => ({
  net_profit: 100, net_profit_percent: 1, max_drawdown: 10, max_drawdown_percent: 0.5,
  profit_factor: 1.5, total_trades: 20, percent_profitable: 50,
  ...over,
});

test('esegue tutte le run pending e finalizza ognuna', async () => {
  const { deps, finalized } = makeDeps({
    runs: [
      { id: 1, symbol: 'EURUSD', timeframe: '15', input_set: { in_0: 2 }, label: 'a' },
      { id: 2, symbol: 'EURUSD', timeframe: '15', input_set: { in_0: 3 }, label: 'b' },
    ],
    // La sequenza deve avere abbastanza valori: il grind legge piu' volte per run (attesa del
    // ricalcolo + stabilizzazione) e lo stub, esaurita la sequenza, ripete l'ultimo valore — cioe'
    // simula un pannello fermo, che da oggi e' `stale_metrics`. Serve un valore FRESCO per run.
    metricsSeq: [M(), M({ net_profit: 200 }), M({ net_profit: 300 }), M({ net_profit: 300 }), M({ net_profit: 400 })],
  });
  const out = await grindSession({
    session_id: 7, entity_id: 'ent1',
    period_start: '2023-01-01', period_end: '2025-01-01',
    recalc_timeout_ms: 50, recalc_stable_checks: 1,
  }, deps);

  assert.equal(out.executed, 2);
  assert.equal(out.stopped_reason, null);
  assert.equal(finalized.length, 2);
  assert.equal(finalized[0].payload.symbol, 'EURUSD');
  // Il valore finalizzato è quello RILETTO dal chart dopo il set, non quello richiesto a occhi chiusi.
  assert.equal(finalized[0].payload.inputs['Risk/Reward'], 2);
  assert.equal(finalized[1].payload.inputs['Risk/Reward'], 3);
  assert.equal(finalized[0].payload.initial_capital, 10000);
  assert.equal(out.rows[0].label, 'a');
});

test('si ferma se il readback non conferma i valori richiesti', async () => {
  const { deps, finalized } = makeDeps({
    runs: [{ id: 1, symbol: 'X', timeframe: '15', input_set: { in_0: 5 } }],
    metricsSeq: [M(), M({ net_profit: 2 })],
  });
  // Dropdown che accetta il set ma non lo applica: il no-op silenzioso noto.
  deps.setInputs = async () => ({ updated_inputs: {}, missing: [] });
  const out = await grindSession({ session_id: 7, entity_id: 'ent1', period_start: '2023-01-01', period_end: '2025-01-01', recalc_timeout_ms: 50, recalc_stable_checks: 1 }, deps);
  assert.equal(out.stopped_reason.kind, 'readback_mismatch');
  assert.equal(finalized.length, 0);
});

test('una run senza trade non viene finalizzata ma NON ferma la matrice', async () => {
  // Su un asse periodo una finestra corta senza trade e' un dato, non un guasto: verificato dal
  // vivo il 2026-08-11 (M15 su 7 giorni fa davvero zero trade). Fermarsi li' buttava via le altre
  // diciannove run della sessione.
  const { deps, finalized } = makeDeps({
    runs: [
      { id: 1, symbol: 'EURUSD', timeframe: '15', input_set: { in_0: 2 } },
      { id: 2, symbol: 'EURUSD', timeframe: '15', input_set: { in_0: 3 } },
    ],
    metricsSeq: [M({ total_trades: 0 })],
  });
  const out = await grindSession({ session_id: 7, entity_id: 'ent1', period_start: '2023-01-01', period_end: '2025-01-01', recalc_timeout_ms: 50, recalc_stable_checks: 1 }, deps);

  // Entrambe le run sono state TENTATE: la prima a zero trade non ha abortito la matrice.
  assert.equal(out.failed, 2);
  assert.equal(out.stopped_reason, null);   // due non bastano a dichiarare il guasto sistemico
  assert.equal(finalized.length, 0);        // ma nessuna viene registrata come backtest valido
  assert.equal(out.rows.length, 2);
  assert.equal(out.rows[0].error, 'zero_trades');
});

test('tre run consecutive a zero trade sono una configurazione rotta, non un periodo corto', async () => {
  const { deps, finalized } = makeDeps({
    runs: [
      { id: 1, symbol: 'X', timeframe: '15', input_set: { in_0: 2 } },
      { id: 2, symbol: 'X', timeframe: '15', input_set: { in_0: 3 } },
      { id: 3, symbol: 'X', timeframe: '15', input_set: { in_0: 4 } },
      { id: 4, symbol: 'X', timeframe: '15', input_set: { in_0: 5 } },
    ],
    metricsSeq: [M({ total_trades: 0, net_profit: 1 }), M({ total_trades: 0, net_profit: 2 }), M({ total_trades: 0, net_profit: 3 }), M({ total_trades: 0, net_profit: 4 })],
  });
  const out = await grindSession({ session_id: 7, entity_id: 'ent1', period_start: '2023-01-01', period_end: '2025-01-01', recalc_timeout_ms: 50, recalc_stable_checks: 1 }, deps);

  assert.equal(out.stopped_reason.kind, 'zero_trades_systemic');
  assert.equal(out.failed, 3);
  assert.equal(finalized.length, 0);
});

test('rispetta max_runs', async () => {
  const { deps, finalized } = makeDeps({
    runs: [
      { id: 1, symbol: 'X', timeframe: '15', input_set: {} },
      { id: 2, symbol: 'X', timeframe: '15', input_set: {} },
      { id: 3, symbol: 'X', timeframe: '15', input_set: {} },
    ],
    metricsSeq: [M(), M({ net_profit: 2 }), M({ net_profit: 3 }), M({ net_profit: 4 })],
  });
  const out = await grindSession({ session_id: 7, entity_id: 'ent1', max_runs: 2, period_start: '2023-01-01', period_end: '2025-01-01', recalc_timeout_ms: 50, recalc_stable_checks: 1 }, deps);
  assert.equal(out.executed, 2);
  assert.equal(finalized.length, 2);
});

test('la run usa i propri period_start/period_end quando li ha', async () => {
  const { deps, finalized } = makeDeps({
    runs: [{ id: 1, symbol: 'X', timeframe: '15', input_set: {}, period_start: '2020-01-01', period_end: '2021-01-01' }],
    metricsSeq: [M(), M({ net_profit: 2 })],
  });
  await grindSession({ session_id: 7, entity_id: 'ent1', period_start: '2023-01-01', period_end: '2025-01-01', recalc_timeout_ms: 50, recalc_stable_checks: 1 }, deps);
  assert.equal(finalized[0].payload.period_start, '2020-01-01');
  assert.equal(finalized[0].payload.period_end, '2021-01-01');
});

test('un 422 sul finalize marca la run failed e prosegue con la successiva', async () => {
  const { deps, finalized } = makeDeps({
    runs: [
      { id: 1, symbol: 'X', timeframe: '15', input_set: {} },
      { id: 2, symbol: 'X', timeframe: '15', input_set: {} },
    ],
    metricsSeq: [M(), M({ net_profit: 2 }), M({ net_profit: 3 })],
  });
  let first = true;
  deps.api.finalize = async (runId, payload) => {
    if (first) { first = false; throw new Error('HTTP 422: Incomplete inputs'); }
    finalized.push({ runId, payload });
    return { data: { id: 20 } };
  };
  const out = await grindSession({ session_id: 7, entity_id: 'ent1', period_start: '2023-01-01', period_end: '2025-01-01', recalc_timeout_ms: 50, recalc_stable_checks: 1 }, deps);
  assert.equal(out.failed, 1);
  assert.equal(out.executed, 1);
  assert.equal(out.stopped_reason, null);
});

test('tre fallimenti consecutivi in finalize sono un guasto sistemico: il grind si ferma e non tocca le run successive', async () => {
  const { deps, finalized } = makeDeps({
    runs: [
      { id: 1, symbol: 'X', timeframe: '15', input_set: {} },
      { id: 2, symbol: 'X', timeframe: '15', input_set: {} },
      { id: 3, symbol: 'X', timeframe: '15', input_set: {} },
      { id: 4, symbol: 'X', timeframe: '15', input_set: {} },
      { id: 5, symbol: 'X', timeframe: '15', input_set: {} },
    ],
    metricsSeq: [M(), M({ net_profit: 2 }), M({ net_profit: 3 }), M({ net_profit: 4 }), M({ net_profit: 5 }), M({ net_profit: 6 })],
  });
  deps.api.finalize = async () => { throw new Error('HTTP 422: Initial Capital mancante'); };
  let nextRunCalls = 0;
  const origNextRun = deps.api.nextRun;
  deps.api.nextRun = async (...args) => { nextRunCalls++; return origNextRun(...args); };

  const out = await grindSession({ session_id: 7, entity_id: 'ent1', period_start: '2023-01-01', period_end: '2025-01-01', recalc_timeout_ms: 50, recalc_stable_checks: 1 }, deps);

  assert.equal(out.stopped_reason.kind, 'systemic_failure');
  assert.equal(out.stopped_reason.run_id, 3);
  assert.equal(out.failed, 3);
  assert.equal(out.executed, 0);
  assert.equal(finalized.length, 0);
  assert.equal(nextRunCalls, 3); // non chiamata per la run 4 o 5: il breaker ha fermato tutto prima
});

test('il contatore dei fallimenti consecutivi si azzera a ogni successo (fallimenti sparsi non sono un guasto sistemico)', async () => {
  const { deps, finalized } = makeDeps({
    runs: [
      { id: 1, symbol: 'X', timeframe: '15', input_set: {} },
      { id: 2, symbol: 'X', timeframe: '15', input_set: {} },
      { id: 3, symbol: 'X', timeframe: '15', input_set: {} },
      { id: 4, symbol: 'X', timeframe: '15', input_set: {} },
    ],
    metricsSeq: [M(), M({ net_profit: 2 }), M({ net_profit: 3 }), M({ net_profit: 4 }), M({ net_profit: 5 })],
  });
  const outcomes = [false, true, false, true]; // fallisce, ok, fallisce, ok
  let i = 0;
  deps.api.finalize = async (runId, payload) => {
    const ok = outcomes[i++];
    if (!ok) throw new Error('HTTP 422: errore isolato');
    finalized.push({ runId, payload });
    return { data: { id: runId * 10 } };
  };
  const out = await grindSession({ session_id: 7, entity_id: 'ent1', period_start: '2023-01-01', period_end: '2025-01-01', recalc_timeout_ms: 50, recalc_stable_checks: 1 }, deps);
  assert.equal(out.stopped_reason, null);
  assert.equal(out.executed, 2);
  assert.equal(out.failed, 2);
});

test('rifiuta di partire se la strategia bersaglio non è sul chart', async () => {
  const { deps, finalized } = makeDeps({
    runs: [{ id: 1, symbol: 'X', timeframe: '15', input_set: { in_0: 2 } }],
    metricsSeq: [M(), M({ net_profit: 2 })],
  });
  deps.ensureVisibleFor = async () => ({ found: false, wasHidden: false, visible: false });

  await assert.rejects(
    () => grindSession({ session_id: 7, entity_id: 'ent1', period_start: '2023-01-01', period_end: '2025-01-01', recalc_timeout_ms: 50, recalc_stable_checks: 1 }, deps),
    /ent1.*data source/s
  );
  assert.equal(finalized.length, 0);
});

test('ogni lettura di metriche è indirizzata all entity_id bersaglio, mai "la prima con un report"', async () => {
  // È IL test che il difetto reale richiedeva: su un chart con più strategie, leggere quella
  // sbagliata produce numeri plausibili e nessun errore. L'unica difesa è che l'id richiesto
  // arrivi a ogni singola lettura.
  const { deps, seen } = makeDeps({
    runs: [
      { id: 1, symbol: 'X', timeframe: '15', input_set: { in_0: 2 } },
      { id: 2, symbol: 'X', timeframe: '15', input_set: { in_0: 3 } },
    ],
    metricsSeq: [M(), M({ net_profit: 2 }), M({ net_profit: 3 })],
  });
  await grindSession({ session_id: 7, entity_id: 'GoZBF3', period_start: '2023-01-01', period_end: '2025-01-01', recalc_timeout_ms: 50, recalc_stable_checks: 1 }, deps);

  assert.ok(seen.reportIds.length > 0);
  assert.deepEqual([...new Set(seen.reportIds)], ['GoZBF3']);
  assert.deepEqual([...new Set(seen.loadingIds)], ['GoZBF3']);
});

test('se il ricalcolo non parte mai e le metriche non cambiano è un no-op silenzioso: niente finalize', async () => {
  const { deps, finalized } = makeDeps({
    runs: [{ id: 1, symbol: 'X', timeframe: '15', input_set: { in_0: 2 } }],
    metricsSeq: [M()], // saturato: le metriche non cambiano mai
    metricheFerme: true, // il pannello NON si aggiorna: e' il difetto che il test descrive
  });
  // Perche' sia un no-op vero serve anche che TradingView NON dichiari il report attuale:
  // se lo dichiara, numeri fermi significano solo che quell'input non li muove.
  deps.attendiReportAggiornato = async () => ({ aggiornato: false, click: 0 });
  deps.readStrategyLoading = async () => false; // isLoading non passa mai a true

  const out = await grindSession({ session_id: 7, entity_id: 'ent1', period_start: '2023-01-01', period_end: '2025-01-01', recalc_timeout_ms: 50, recalc_stable_checks: 1 }, deps);

  assert.equal(out.stopped_reason.kind, 'silent_noop');
  assert.equal(finalized.length, 0);
});

test('se isLoading non è leggibile si degrada all euristica e NON si accusa un no-op invisibile', async () => {
  // Se un domani TradingView togliesse isLoading(), il grind deve continuare a funzionare
  // come prima, non dichiarare no-op ogni singola run e fermare la matrice.
  const { deps, finalized } = makeDeps({
    runs: [{ id: 1, symbol: 'X', timeframe: '15', input_set: { in_0: 2 } }],
    metricsSeq: [M(), M({ net_profit: 2 })],
  });
  deps.readStrategyLoading = async () => null;

  const out = await grindSession({ session_id: 7, entity_id: 'ent1', period_start: '2023-01-01', period_end: '2025-01-01', recalc_timeout_ms: 50, recalc_stable_checks: 1 }, deps);

  assert.equal(out.stopped_reason, null);
  assert.equal(finalized.length, 1);
});

test('registra il valore FINALE quando le metriche cambiano solo alla fine del ricalcolo', async () => {
  // Il ciclo reale misurato dal vivo: isLoading true per ~1,1 s, metriche nuove pubblicate al
  // ritorno a false. Il grind deve salvare quelle, non ciò che c'era mentre calcolava.
  const vecchio = M({ total_trades: 208, net_profit: -18 });
  const finale = M({ total_trades: 288, net_profit: 415 });

  const { deps, finalized } = makeDeps({
    runs: [{ id: 1, symbol: 'X', timeframe: '15', input_set: { in_0: 2 } }],
    metricsSeq: [vecchio, vecchio, finale],
  });
  // isLoading: true per due letture, poi false — le metriche cambiano solo dopo.
  let ticks = 0;
  deps.readStrategyLoading = async () => (ticks++ < 2);

  const out = await grindSession({
    session_id: 7, entity_id: 'ent1',
    period_start: '2023-01-01', period_end: '2025-01-01',
    recalc_timeout_ms: 2000, recalc_stable_checks: 3,
  }, deps);

  assert.equal(out.executed, 1);
  assert.equal(finalized[0].payload.total_trades, 288);
  assert.equal(finalized[0].payload.net_profit, 415);
  assert.notEqual(finalized[0].payload.total_trades, 208);
});

test('una run con input_set vuoto non viene scambiata per un no-op silenzioso', async () => {
  // Girare sugli input correnti è legittimo: senza set non c'è ricalcolo, e non ricalcolare
  // NON è un difetto. Fermare la matrice qui sarebbe un falso allarme.
  const { deps, finalized } = makeDeps({
    // Il chart finto parte da EURUSD/15, quindi questa run NON cambia contesto: e' il punto del
    // test. Prima chiedeva symbol 'X', cioe' un cambio di simbolo — e li' metriche identiche non
    // sono legittime ma IMPOSSIBILI. Il test passava solo perche' il controllo non esisteva.
    runs: [{ id: 1, symbol: 'EURUSD', timeframe: '15', input_set: {} }],
    metricsSeq: [M()], // metriche invariate, come è giusto che sia
  });
  deps.readStrategyLoading = async () => false;

  const out = await grindSession({ session_id: 7, entity_id: 'ent1', period_start: '2023-01-01', period_end: '2025-01-01', recalc_timeout_ms: 50, recalc_stable_checks: 1 }, deps);

  assert.equal(out.stopped_reason, null);
  assert.equal(finalized.length, 1);
});

// --- I QUATTRO ASSI DELLA MATRICE ------------------------------------------------------------
// Questi test esistono per un disastro reale (2026-08-11): bt_grind applicava SOLO l'input_set e
// scriveva symbol, timeframe e periodo della run nel payload come se li avesse imposti. Venti run
// richieste su due timeframe e dieci periodi hanno prodotto dieci copie dello stesso backtest,
// ognuna con un'etichetta che non le apparteneva. Nessuno dei 57 test di allora se ne accorgeva,
// perche' nessuno faceva variare quegli assi.

test('applica symbol e timeframe della run al chart, non solo gli input', async () => {
  const { deps, chart } = makeDeps({
    runs: [{ id: 1, symbol: 'TVC:NDQ', timeframe: '5', input_set: { in_0: 2 } }],
    metricsSeq: [M(), M({ net_profit: 2 })],
  });
  await grindSession({ session_id: 7, entity_id: 'ent1', period_start: '2023-01-01', period_end: '2025-01-01', recalc_timeout_ms: 50, recalc_stable_checks: 1 }, deps);
  assert.equal(chart.symbol, 'TVC:NDQ');
  assert.equal(chart.resolution, '5');
});

test('si ferma se il timeframe non viene applicato davvero', async () => {
  const { deps, finalized } = makeDeps({
    runs: [{ id: 1, symbol: 'EURUSD', timeframe: '5', input_set: { in_0: 2 } }],
    metricsSeq: [M(), M({ net_profit: 2 })],
  });
  deps.setTimeframe = async () => ({ success: true }); // accetta ma non cambia nulla
  const out = await grindSession({ session_id: 7, entity_id: 'ent1', period_start: '2023-01-01', period_end: '2025-01-01', recalc_timeout_ms: 50, recalc_stable_checks: 1 }, deps);
  assert.equal(out.stopped_reason.kind, 'timeframe_not_applied');
  assert.equal(finalized.length, 0);
});

test('si ferma se il periodo non viene applicato davvero', async () => {
  const { deps, finalized } = makeDeps({
    runs: [{ id: 1, symbol: 'EURUSD', timeframe: '15', period_start: '2026-08-04', period_end: '2026-08-11', input_set: {} }],
    metricsSeq: [M()],
  });
  deps.setCustomPeriod = async () => ({ applied: false, label: null, from: null, to: null, error: 'dialog non compilabile' });
  const out = await grindSession({ session_id: 7, entity_id: 'ent1', period_start: '2023-01-01', period_end: '2025-01-01', recalc_timeout_ms: 50, recalc_stable_checks: 1 }, deps);
  assert.equal(out.stopped_reason.kind, 'period_not_applied');
  assert.equal(finalized.length, 0);
});

test('registra il periodo REALE applicato da TradingView, non quello richiesto', async () => {
  // Caso vero: si chiede dal 2020 ma la storia disponibile parte dal 2023. Il backtest e' valido,
  // ma va etichettato con quello che e' stato davvero misurato.
  const { deps, finalized } = makeDeps({
    runs: [{ id: 1, symbol: 'EURUSD', timeframe: '15', period_start: '2020-01-01', period_end: '2026-08-11', input_set: { in_0: 2 } }],
    metricsSeq: [M(), M({ net_profit: 2 })],
  });
  deps.setCustomPeriod = async () => ({ applied: true, label: '4 ago 2023 — 11 ago 2026', from: '2023-08-04', to: '2026-08-11' });
  deps.readTestPeriod = async () => ({ label: '4 ago 2023 — 11 ago 2026', from: '2023-08-04', to: '2026-08-11' });

  const out = await grindSession({ session_id: 7, entity_id: 'ent1', period_start: '2023-01-01', period_end: '2025-01-01', recalc_timeout_ms: 50, recalc_stable_checks: 1 }, deps);
  assert.equal(out.executed, 1);
  assert.equal(finalized[0].payload.period_start, '2023-08-04');
  assert.notEqual(finalized[0].payload.period_start, '2020-01-01');
  assert.equal(finalized[0].payload.extra_metrics.period_requested, '2020-01-01 → 2026-08-11');
  assert.equal(finalized[0].payload.extra_metrics.period_applied, '4 ago 2023 — 11 ago 2026');
});

test('con un periodo ristretto le metriche vengono dal PANNELLO, non dall API interna cieca al periodo', async () => {
  const { deps, finalized } = makeDeps({
    runs: [{ id: 1, symbol: 'EURUSD', timeframe: '15', period_start: '2026-08-04', period_end: '2026-08-11', input_set: { in_0: 2 } }],
    metricsSeq: [M({ total_trades: 288, net_profit: 28309 })], // l'API interna vede tutto lo storico
  });
  // Il pannello deve CAMBIARE dopo il set: uno stub che risponde sempre lo stesso valore e' il
  // pannello fermo che dal 2026-08-11 rifiutiamo (stale_metrics), non un caso legittimo.
  let dopoIlSet = false;
  const setOriginale = deps.setInputs;
  deps.setInputs = async (arg) => { const r = await setOriginale(arg); dopoIlSet = true; return r; };
  deps.readPanelMetrics = async () => ({
    success: true, source: 'panel',
    metrics: dopoIlSet
      ? { total_trades: 3, net_profit: -101.14, net_profit_percent: -0.001, max_drawdown: 2104.68, max_drawdown_percent: 0.0206, percent_profitable: 0.3333, profit_factor: 0.952 }
      : { total_trades: 9, net_profit: -50, net_profit_percent: -0.0005, max_drawdown: 1000, max_drawdown_percent: 0.01, percent_profitable: 0.2, profit_factor: 0.8 },
  });

  const out = await grindSession({ session_id: 7, entity_id: 'ent1', period_start: '2023-01-01', period_end: '2025-01-01', recalc_timeout_ms: 50, recalc_stable_checks: 1 }, deps);
  assert.equal(out.executed, 1);
  assert.equal(finalized[0].payload.total_trades, 3);
  assert.equal(finalized[0].payload.net_profit, -101.14);
  assert.equal(finalized[0].payload.extra_metrics.metrics_source, 'panel');
});

// "Statistiche chiave" non ha lo Sharpe: con un periodo ristretto arrivava SEMPRE null, e ogni
// collaudo finiva `non_conclusiva` («non ha uno Sharpe registrato»). Il report del periodo sta nello
// stato React del tester; si prende solo se e' lo stesso report che il pannello sta mostrando.
function runConPeriodoRistretto(reportDelPeriodo) {
  const h = makeDeps({
    runs: [{ id: 1, symbol: 'EURUSD', timeframe: '15', period_start: '2023-11-06', period_end: '2026-10-01', input_set: { in_0: 2 } }],
    metricsSeq: [M({ total_trades: 288, net_profit: 28309 })],
  });
  let dopoIlSet = false;
  const setOriginale = h.deps.setInputs;
  h.deps.setInputs = async (arg) => { const r = await setOriginale(arg); dopoIlSet = true; return r; };
  const pannello = { total_trades: 61, net_profit: 4210.55, net_profit_percent: 0.0421, max_drawdown: 900, max_drawdown_percent: 0.009, percent_profitable: 0.45, profit_factor: 1.3 };
  h.deps.readPanelMetrics = async () => ({
    success: true, source: 'panel',
    metrics: dopoIlSet ? pannello : { ...pannello, total_trades: 9, net_profit: -50 },
  });
  h.deps.readTestPeriod = async () => ({ label: '6 nov 2023 — 1 ott 2026', from: '2023-11-06', to: '2026-10-01' });
  h.deps.readPeriodReport = async () => reportDelPeriodo(pannello);
  return h;
}

const reportCoerente = (p) => ({
  found: true, ambiguous: false,
  backtest_from: Date.UTC(2023, 10, 6, 14, 30), backtest_to: Date.UTC(2026, 9, 1, 20, 0),
  total_trades: p.total_trades, net_profit: p.net_profit + 0.004, total_profit: p.net_profit + 0.004, sharpe: 0.3124, sortino: 0.5511,
});

test('periodo ristretto: lo Sharpe del periodo arriva dal report React se coincide col pannello', async () => {
  const { deps, finalized } = runConPeriodoRistretto(reportCoerente);
  const out = await grindSession({ session_id: 7, entity_id: 'ent1', recalc_timeout_ms: 50, recalc_stable_checks: 1 }, deps);
  assert.equal(out.executed, 1);
  const p = finalized[0].payload;
  assert.equal(p.total_trades, 61);
  assert.equal(p.sharpe, 0.3124);
  assert.equal(p.sortino, 0.5511);
  assert.equal(p.extra_metrics.metrics_source, 'panel');
  assert.equal(p.extra_metrics.risk_metrics_source, 'period_report');
  assert.equal(p.extra_metrics.risk_metrics_unavailable, undefined);
});

test('periodo ristretto: un report con altri trade (storico intero) NON presta il suo Sharpe', async () => {
  const h = runConPeriodoRistretto((p) => ({ ...reportCoerente(p), total_trades: 288, net_profit: 28309, sharpe: 1.9 }));
  await grindSession({ session_id: 7, entity_id: 'ent1', recalc_timeout_ms: 50, recalc_stable_checks: 1 }, h.deps);
  const p = h.finalized[0].payload;
  assert.equal(p.sharpe, null);
  assert.equal(p.sortino, null);
  assert.equal(p.total_trades, 61);
  assert.match(p.extra_metrics.risk_metrics_unavailable, /trade/);
  assert.equal(p.extra_metrics.risk_metrics_source, undefined);
});

test('periodo ristretto: report illeggibile = Sharpe null e run comunque finalizzata', async () => {
  const h = runConPeriodoRistretto(() => { throw new Error('fiber non trovata'); });
  const out = await grindSession({ session_id: 7, entity_id: 'ent1', recalc_timeout_ms: 50, recalc_stable_checks: 1 }, h.deps);
  assert.equal(out.executed, 1);
  assert.equal(h.finalized[0].payload.sharpe, null);
  assert.match(h.finalized[0].payload.extra_metrics.risk_metrics_unavailable, /fiber non trovata/);
});

test('senza periodo ristretto lo Sharpe resta quello dell API interna e il report non si legge', async () => {
  const { deps, finalized } = makeDeps({
    runs: [{ id: 1, symbol: 'EURUSD', timeframe: '15', input_set: { in_0: 2 } }],
    metricsSeq: [M(), M({ net_profit: 200, sharpe_ratio: 0.8, sortino_ratio: 1.1 })],
  });
  let letture = 0;
  deps.readPeriodReport = async () => { letture += 1; return { found: false }; };
  await grindSession({ session_id: 7, entity_id: 'ent1', recalc_timeout_ms: 50, recalc_stable_checks: 1 }, deps);
  assert.equal(finalized[0].payload.sharpe, 0.8);
  assert.equal(letture, 0);
  assert.equal(finalized[0].payload.extra_metrics.risk_metrics_unavailable, undefined);
});

test('periodo ristretto e pannello illeggibile: NON si ripiega sull API interna, si fallisce', async () => {
  // Difetto trovato dal vivo il 2026-08-11: dopo un cambio di timeframe il pannello era ancora in
  // ridisegno, il codice ripiegava sull'API interna — che ignora il periodo — e la run "3 giorni"
  // ha registrato i 288 trade dello storico intero. Un ripiego su una fonte che si SA sbagliata
  // per questa configurazione e' peggio di un fallimento.
  const { deps, finalized } = makeDeps({
    runs: [{ id: 1, symbol: 'EURUSD', timeframe: '15', period_start: '2026-08-08', period_end: '2026-08-11', input_set: { in_0: 2 } }],
    metricsSeq: [M({ total_trades: 288, net_profit: 28309 })],
  });
  deps.readPanelMetrics = async () => ({ success: false, retryable: true, metrics: {}, source: 'panel', error: 'pannello in ridisegno' });

  const out = await grindSession({ session_id: 7, entity_id: 'ent1', period_start: '2023-01-01', period_end: '2025-01-01', recalc_timeout_ms: 50, recalc_stable_checks: 1 }, deps);

  assert.equal(out.executed, 0);
  assert.equal(finalized.length, 0);
  assert.equal(out.stopped_reason.kind, 'panel_unreadable');
  assert.match(out.stopped_reason.detail, /pannello/i);
});

test('periodo ristretto: il pannello che arriva in ritardo viene atteso, non fatto fallire', async () => {
  // Il rovescio del test precedente: un ritardo di rendering non deve bruciare la run.
  let tentativi = 0;
  const { deps, finalized } = makeDeps({
    runs: [{ id: 1, symbol: 'EURUSD', timeframe: '15', period_start: '2026-08-08', period_end: '2026-08-11', input_set: { in_0: 2 } }],
    metricsSeq: [M()],
  });
  // Dopo il ridisegno il pannello deve dare un valore NUOVO: restare su una costante sarebbe il
  // pannello fermo, cioe' un difetto, non un ritardo.
  let applicato = false;
  const setOrig = deps.setInputs;
  deps.setInputs = async (arg) => { const r = await setOrig(arg); applicato = true; return r; };
  deps.readPanelMetrics = async () => {
    tentativi++;
    if (tentativi <= 3) return { success: false, retryable: true, metrics: {}, source: 'panel', error: 'in ridisegno' };
    return applicato
      ? { success: true, source: 'panel', metrics: M({ total_trades: 5, net_profit: 42 }) }
      : { success: true, source: 'panel', metrics: M({ total_trades: 11, net_profit: 7 }) };
  };

  const out = await grindSession({ session_id: 7, entity_id: 'ent1', period_start: '2023-01-01', period_end: '2025-01-01', recalc_timeout_ms: 3000, recalc_stable_checks: 1 }, deps);

  assert.equal(out.executed, 1);
  assert.equal(finalized[0].payload.total_trades, 5);
  assert.ok(tentativi > 3);
});

test('senza filtro di periodo si usa l API interna, piu ricca (Sharpe e Sortino)', async () => {
  const { deps, finalized } = makeDeps({
    // Due valori in sequenza: il primo e' la baseline letta a inizio grind, il secondo il
    // risultato DOPO il set. Con un valore solo il risultato sarebbe identico alla baseline —
    // che dal 2026-08-11 e' `stale_metrics`, non un dato.
    runs: [{ id: 1, symbol: 'EURUSD', timeframe: '15', input_set: { in_0: 2 } }],
    metricsSeq: [
      M({ total_trades: 288, net_profit: 1 }),
      M({ total_trades: 288, sharpe_ratio: 0.3, sortino_ratio: 0.77 }),
    ],
  });
  // pannello e API concordano sul numero di trade => nessun filtro attivo
  deps.readPanelMetrics = async () => ({ success: true, source: 'panel', metrics: { total_trades: 288, net_profit: 1 } });

  await grindSession({ session_id: 7, entity_id: 'ent1', period_start: '2023-01-01', period_end: '2025-01-01', recalc_timeout_ms: 50, recalc_stable_checks: 1 }, deps);
  assert.equal(finalized[0].payload.extra_metrics.metrics_source, 'internal_api');
  assert.equal(finalized[0].payload.sharpe, 0.3);
  assert.equal(finalized[0].payload.sortino, 0.77);
});

test('rimette nascosta la strategia se era nascosta prima del grind', async () => {
  const { deps } = makeDeps({
    runs: [{ id: 1, symbol: 'X', timeframe: '15', input_set: { in_0: 2 } }],
    metricsSeq: [M(), M({ net_profit: 2 })],
  });
  deps.ensureVisibleFor = async () => ({ found: true, wasHidden: true, visible: true });
  const restored = [];
  deps.setStrategyVisibility = async (id, visible) => { restored.push({ id, visible }); return true; };

  const out = await grindSession({ session_id: 7, entity_id: 'ent1', period_start: '2023-01-01', period_end: '2025-01-01', recalc_timeout_ms: 50, recalc_stable_checks: 1 }, deps);

  assert.equal(out.executed, 1);
  assert.deepEqual(restored, [{ id: 'ent1', visible: false }]);
});

test('non tocca la visibilità se la strategia era già visibile', async () => {
  const { deps } = makeDeps({
    runs: [{ id: 1, symbol: 'X', timeframe: '15', input_set: { in_0: 2 } }],
    metricsSeq: [M(), M({ net_profit: 2 })],
  });
  const restored = [];
  deps.setStrategyVisibility = async (id, visible) => { restored.push({ id, visible }); return true; };

  await grindSession({ session_id: 7, entity_id: 'ent1', period_start: '2023-01-01', period_end: '2025-01-01', recalc_timeout_ms: 50, recalc_stable_checks: 1 }, deps);
  assert.deepEqual(restored, []);
});


// --- METRICHE FERME (incidente sessione 43, 2026-08-11) ---------------------------------------
// Il pannello Strategy Tester e' ASINCRONO rispetto al ricalcolo: isLoading() torna false e il DOM
// mostra ancora i numeri della run PRECEDENTE. detectAnomaly accettava quel caso — bastava che il
// motore avesse ricalcolato e il readback fosse corretto — e finalizzava. Risultato misurato in
// produzione: 15 backtest M5 su 19 identici al bit con input_set diversi, e lo stesso identico
// risultato su tutti i 9 M15 e su uno M5.

test('metriche identiche dopo un cambio di TIMEFRAME: impossibile, si ferma', async () => {
  const { deps, finalized } = makeDeps({
    runs: [{ id: 1, symbol: 'EURUSD', timeframe: '5', input_set: {} }],
    metricsSeq: [M()], // il pannello resta fermo sui numeri di prima
    metricheFerme: true, // il pannello NON si aggiorna: e' il difetto che il test descrive
  });
  // Il banner NON se ne va: TradingView continua a dichiarare il report obsoleto. E' questa la
  // condizione che rende sospetta l'identita' dei numeri — non l'identita' in se'.
  deps.attendiReportAggiornato = async () => ({ aggiornato: false, click: 1 });

  const out = await grindSession({
    session_id: 7, entity_id: 'ent1', period_start: '2023-01-01', period_end: '2025-01-01',
    recalc_timeout_ms: 50, recalc_stable_checks: 1,
  }, deps);

  assert.equal(out.stopped_reason?.kind, 'stale_metrics');
  assert.match(out.stopped_reason.detail, /impossibile/);
  assert.equal(finalized.length, 0, 'non deve finalizzare NIENTE con metriche ferme');
});

test('metriche identiche dopo un cambio di INPUT: si ferma invece di scrivere', async () => {
  const { deps, finalized } = makeDeps({
    runs: [{ id: 1, symbol: 'EURUSD', timeframe: '15', input_set: { in_0: 3 } }],
    metricsSeq: [M()],
    metricheFerme: true, // il pannello NON si aggiorna: e' il difetto che il test descrive
  });
  // Il banner NON se ne va: TradingView continua a dichiarare il report obsoleto. E' questa la
  // condizione che rende sospetta l'identita' dei numeri — non l'identita' in se'.
  deps.attendiReportAggiornato = async () => ({ aggiornato: false, click: 1 });

  const out = await grindSession({
    session_id: 7, entity_id: 'ent1', period_start: '2023-01-01', period_end: '2025-01-01',
    recalc_timeout_ms: 50, recalc_stable_checks: 1,
  }, deps);

  assert.equal(out.stopped_reason?.kind, 'stale_metrics');
  assert.equal(finalized.length, 0);
});

test('pannello LENTO: le riletture recuperano il valore nuovo e la run si finalizza', async () => {
  // Il caso che il fix deve salvare, non uccidere: il pannello arriva in ritardo ma ARRIVA.
  // baseline -> ancora baseline (ritardo) -> valore nuovo.
  const { deps, finalized } = makeDeps({
    runs: [{ id: 1, symbol: 'EURUSD', timeframe: '15', input_set: { in_0: 3 } }],
    metricsSeq: [M({ total_trades: 100, net_profit: 10 })],
  });
  // Il banner NON se ne va: TradingView continua a dichiarare il report obsoleto. E' questa la
  // condizione che rende sospetta l'identita' dei numeri — non l'identita' in se'.
  deps.attendiReportAggiornato = async () => ({ aggiornato: false, click: 1 });
  // Il pannello arriva in ritardo: due letture col valore vecchio, poi quello nuovo. Serve uno
  // stub esplicito perche' le letture di makeDeps sono (giustamente) idempotenti.
  let letture = 0;
  let cambiato = false;
  const setOrig = deps.setInputs;
  deps.setInputs = async (arg) => { const r = await setOrig(arg); cambiato = true; letture = 0; return r; };
  deps.readReportFor = async () => {
    if (!cambiato) return { success: true, metrics: M({ total_trades: 100, net_profit: 10 }) };
    letture += 1;
    return { success: true, metrics: letture <= 3 ? M({ total_trades: 100, net_profit: 10 }) : M({ total_trades: 100, net_profit: 999 }) };
  };
  deps.readPanelMetrics = async () => ({ success: false, retryable: true, metrics: {}, source: 'panel' });

  const out = await grindSession({
    session_id: 7, entity_id: 'ent1', period_start: '2023-01-01', period_end: '2025-01-01',
    recalc_timeout_ms: 50, recalc_stable_checks: 1,
  }, deps);

  assert.equal(out.stopped_reason, null);
  assert.equal(finalized.length, 1);
  assert.equal(finalized[0].payload.net_profit, 999, 'deve registrare il valore RILETTO, non quello fermo');
});

test('cambio di PERIODO: metriche identiche = stale (l asse periodo da solo deve bastare)', async () => {
  // Il caso classico della matrice: stesso symbol, stesso timeframe, stesso input_set, cambia solo
  // la finestra. Se il periodo non contasse come cambio di contesto, il controllo non scatterebbe
  // proprio dove serve di piu'.
  const { deps, finalized } = makeDeps({
    runs: [{ id: 1, symbol: 'EURUSD', timeframe: '15', input_set: {}, period_start: '2026-07-12', period_end: '2026-08-11' }],
    metricsSeq: [M()],
    metricheFerme: true, // il pannello NON si aggiorna: e' il difetto che il test descrive
  });
  // Il banner NON se ne va: TradingView continua a dichiarare il report obsoleto. E' questa la
  // condizione che rende sospetta l'identita' dei numeri — non l'identita' in se'.
  deps.attendiReportAggiornato = async () => ({ aggiornato: false, click: 1 });

  const out = await grindSession({
    session_id: 7, entity_id: 'ent1', period_start: '2023-01-01', period_end: '2025-01-01',
    recalc_timeout_ms: 50, recalc_stable_checks: 1,
  }, deps);

  assert.equal(out.stopped_reason?.kind, 'stale_metrics');
  assert.equal(finalized.length, 0);
});

// --- "Il report è obsoleto" (causa radice, 2026-08-11) ----------------------------------------
// Col Periodo di test su un intervallo personalizzato (modalita' ESTESO) TradingView NON ricalcola
// il report quando cambia un input: lo marca obsoleto e aspetta il pulsante "Aggiorna report".
// Misurato: RR 2->6 + 30 s di attesa = pannello fermo; click = numeri nuovi dopo 10,6 s.
// Senza questo passo OGNI run della matrice registra le metriche della configurazione precedente.

test('ogni run chiede l aggiornamento del report obsoleto', async () => {
  const { deps, seen } = makeDeps({
    runs: [
      { id: 1, symbol: 'EURUSD', timeframe: '15', input_set: { in_0: 2 } },
      { id: 2, symbol: 'EURUSD', timeframe: '15', input_set: { in_0: 3 } },
    ],
    metricsSeq: [M(), M({ net_profit: 200 }), M({ net_profit: 300 }), M({ net_profit: 300 }), M({ net_profit: 400 })],
  });

  await grindSession({
    session_id: 7, entity_id: 'ent1', period_start: '2023-01-01', period_end: '2025-01-01',
    recalc_timeout_ms: 50, recalc_stable_checks: 1,
  }, deps);

  assert.equal(seen.refreshChiamato, 2, 'va chiamato una volta per run, dopo il set degli input');
});

test('la baseline viene dallo stesso canale delle metriche, non dall API interna', async () => {
  // Il buco che produceva l'alternanza done/stale/done/stale in produzione: a inizio grind
  // `prevFp` veniva da readReportFor (API interna, cieca al periodo), quindi con un periodo
  // ristretto la PRIMA run di ogni invocazione non veniva mai confrontata col pannello e
  // finalizzava i numeri della configurazione precedente.
  const { deps, finalized } = makeDeps({
    runs: [{ id: 1, symbol: 'EURUSD', timeframe: '15', input_set: { in_0: 2 }, period_start: '2026-07-12', period_end: '2026-08-11' }],
    metricsSeq: [M()],
  });
  // Il banner NON se ne va: TradingView continua a dichiarare il report obsoleto. E' questa la
  // condizione che rende sospetta l'identita' dei numeri — non l'identita' in se'.
  deps.attendiReportAggiornato = async () => ({ aggiornato: false, click: 1 });
  // Il pannello resta FERMO su un valore, mentre l'API interna ne dà un altro (è cieca al periodo).
  deps.readPanelMetrics = async () => ({ success: true, source: 'panel', metrics: M({ total_trades: 777 }) });

  const out = await grindSession({
    session_id: 7, entity_id: 'ent1', period_start: '2023-01-01', period_end: '2025-01-01',
    recalc_timeout_ms: 50, recalc_stable_checks: 1,
  }, deps);

  assert.equal(out.stopped_reason?.kind, 'stale_metrics');
  assert.equal(finalized.length, 0, 'il pannello fermo non deve piu sfuggire alla prima run');
});

// --- Sessione "completata" che non lo era (incidente 2026-08-11, run 1140) --------------------
// bt_grind e' uscito per un'eccezione DOPO markRunning: la run e' rimasta `running`, e siccome
// nextRun serve solo le `pending` era persa per sempre. Risultato: sessione chiusa con 10
// backtest su 20 e nessun errore visibile.

test('un eccezione durante la run NON la lascia appesa in running', async () => {
  const { deps } = makeDeps({
    // TF 5 contro il chart finto che parte da 15: cosi' il cambio di timeframe avviene davvero
    // ed e' quello a esplodere. Con '15' non sarebbe stato chiamato affatto.
    runs: [{ id: 1, symbol: 'EURUSD', timeframe: '5', input_set: { in_0: 2 } }],
    metricsSeq: [M(), M({ net_profit: 2 })],
  });
  const falliti = [];
  deps.api.markFailed = async (runId, err) => { falliti.push({ runId, err }); return {}; };
  // Qualunque cosa esploda a meta' run: qui il cambio di timeframe, che e' il punto in cui e'
  // successo davvero.
  deps.setTimeframe = async () => { throw new Error('CDP timeout durante il cambio di timeframe'); };

  const out = await grindSession({ session_id: 7, entity_id: 'ent1', period_start: '2023-01-01', period_end: '2025-01-01', recalc_timeout_ms: 50, recalc_stable_checks: 1 }, deps);

  assert.equal(falliti.length, 1, 'la run va marcata failed, non lasciata running');
  assert.match(falliti[0].err, /CDP timeout/);
  assert.equal(out.stopped_reason?.kind, 'tradingview_unreachable');
  assert.match(out.stopped_reason.detail, /CDP timeout/);
});

test('le run rimaste appese in running vengono rimesse in coda a inizio grind', async () => {
  const { deps } = makeDeps({
    runs: [{ id: 9, symbol: 'EURUSD', timeframe: '15', input_set: { in_0: 2 } }],
    metricsSeq: [M(), M({ net_profit: 2 })],
  });
  const recuperate = [];
  deps.api.listRuns = async (sid, status) => (status === 'running' ? [{ id: 1140 }, { id: 1141 }] : []);
  deps.api.reclaimRun = async (id) => { recuperate.push(id); return {}; };

  await grindSession({ session_id: 7, entity_id: 'ent1', period_start: '2023-01-01', period_end: '2025-01-01', recalc_timeout_ms: 50, recalc_stable_checks: 1 }, deps);

  assert.deepEqual(recuperate, [1140, 1141]);
});

// --- La baseline va presa DOPO il cambio di contesto (incidente #638, 2026-08-11) -------------
// Prima veniva letta a inizio run, cioe' prima del cambio di timeframe. Su una transizione M5→M15
// la baseline era un valore M5, mentre il pannello mostrava ancora il risultato M15 della run
// PRECEDENTE: diverso dalla baseline, quindi "cambiato", quindi accettato. Il backtest #638
// ("Solo Long", short disattivato) ha cosi' registrato i 169 trade di #637 (short attivo).

test('cambio di timeframe + pannello fermo sui numeri della run prima = stale, non "cambiato"', async () => {
  const { deps, finalized } = makeDeps({
    runs: [{ id: 1, symbol: 'EURUSD', timeframe: '5', input_set: { in_0: 7 }, period_start: '2024-08-11', period_end: '2026-08-11' }],
    metricsSeq: [M()],
  });
  // Il banner NON se ne va: TradingView continua a dichiarare il report obsoleto. E' questa la
  // condizione che rende sospetta l'identita' dei numeri — non l'identita' in se'.
  deps.attendiReportAggiornato = async () => ({ aggiornato: false, click: 1 });

  // Il chart finto parte da TF 15. Il pannello simula il difetto reale:
  //  - finche' siamo su TF 15 (prima del cambio) mostra il valore della run precedente;
  //  - dopo il passaggio a TF 5 continua a mostrare LO STESSO valore, perche' non si e' aggiornato.
  // Con la baseline presa prima del cambio, quel valore sembrava "nuovo". Ora no.
  const { chart } = makeDeps({ runs: [], metricsSeq: [M()] }); // solo per non confondere le closure
  void chart;
  deps.readPanelMetrics = async () => ({ success: true, source: 'panel', metrics: M({ total_trades: 169, net_profit: -630 }) });

  const out = await grindSession({
    session_id: 7, entity_id: 'ent1', period_start: '2024-08-11', period_end: '2026-08-11',
    recalc_timeout_ms: 300, recalc_stable_checks: 1, recalc_step_ms: 10,
  }, deps);

  assert.equal(out.stopped_reason?.kind, 'stale_metrics');
  assert.equal(finalized.length, 0, 'non deve registrare i numeri della run precedente');
});

test('la baseline viene fotografata DOPO l applicazione del contesto', async () => {
  // Ordine atteso: setTimeframe -> (report) -> letture di baseline -> setInputs.
  const ordine = [];
  const { deps } = makeDeps({
    runs: [{ id: 1, symbol: 'EURUSD', timeframe: '5', input_set: { in_0: 7 } }],
    metricsSeq: [M(), M({ net_profit: 999 })],
  });
  const tfOrig = deps.setTimeframe;
  deps.setTimeframe = async (a) => { ordine.push('timeframe'); return tfOrig(a); };
  const readOrig = deps.readReportFor;
  deps.readReportFor = async (id) => { ordine.push('lettura'); return readOrig(id); };
  const setOrig = deps.setInputs;
  deps.setInputs = async (a) => { ordine.push('inputs'); return setOrig(a); };

  await grindSession({ session_id: 7, entity_id: 'ent1', period_start: '2023-01-01', period_end: '2025-01-01', recalc_timeout_ms: 300, recalc_stable_checks: 1, recalc_step_ms: 10 }, deps);

  const iTf = ordine.indexOf('timeframe');
  const iInputs = ordine.indexOf('inputs');
  const letturePrimaDegliInput = ordine.slice(iTf, iInputs).filter((x) => x === 'lettura').length;
  assert.ok(iTf >= 0 && iInputs > iTf, 'il timeframe si applica prima degli input');
  assert.ok(letturePrimaDegliInput > 0, 'la baseline va letta fra il cambio di contesto e il set degli input');
});

// --- Una baseline VUOTA non e' una baseline (incidenti #999 e #1006, 2026-08-23) --------------
// Dopo un rilancio di TradingView il chart sta ancora caricando e il pannello non ha metriche. La
// baseline usciva quindi vuota, e rispetto al nulla QUALUNQUE numero sembra "cambiato" — compreso
// quello che il pannello mostra ancora della configurazione salvata sul chart. Da qui #999
// (sessione 63) e #1006 (sessione 64): 553 trade e -14.049,87 identici al centesimo, prodotti a
// settimane di distanza da due configurazioni DIVERSE. Nessuno dei due era storico troncato: erano
// due letture dello stesso stato di partenza, accettate perche' non c'era niente con cui smentirle.

test('baseline vuota: il primo numero che compare non e un risultato, e non va finalizzato', async () => {
  const { deps, finalized } = makeDeps({
    runs: [{ id: 1, symbol: 'EURUSD', timeframe: '15', input_set: { in_0: 7 } }],
    metricsSeq: [M()],
  });
  const stale = M({ total_trades: 553, net_profit: -14049.87 });
  // Il pannello non ha metriche finche' il chart sta caricando — cioe' per tutta la fase in cui si
  // fotografa la baseline. Poi compare lo stato salvato sul chart, che NON e' il risultato di questa
  // run: e' quello che c'era prima. Modellato sul tempo del grind (prima/dopo il set), non sul numero
  // di letture: il grind ne fa migliaia, e un contatore si esaurirebbe prima ancora della baseline.
  let inputApplicati = false;
  const setOrig = deps.setInputs;
  deps.setInputs = async (a) => { inputApplicati = true; return setOrig(a); };
  deps.readReportFor = async () => (inputApplicati ? { success: true, metrics: stale } : { success: true, metrics: {} });
  deps.readPanelMetrics = async () => (inputApplicati
    ? { success: true, source: 'panel', metrics: stale }
    : { success: true, source: 'panel', metrics: {} });

  const out = await grindSession({
    session_id: 7, entity_id: 'ent1', period_start: '2023-01-01', period_end: '2025-01-01',
    recalc_timeout_ms: 300, recalc_stable_checks: 1, recalc_step_ms: 10,
  }, deps);

  assert.equal(finalized.length, 0, 'una baseline vuota non autorizza a finalizzare il primo numero che compare');
  assert.ok(out.stopped_reason, 'senza una baseline con cui confrontarsi il grind deve fermarsi, non accettare');
});

test('input gia uguali a quelli richiesti: nessun ricalcolo atteso, la run passa', async () => {
  // La prima run di una matrice e' quasi sempre la configurazione di default, cioe' quella gia'
  // sul chart. Nessun input cambia, quindi nessun ricalcolo e metriche identiche alla baseline:
  // e' il comportamento GIUSTO. Il 2026-08-11 questa run moriva di `silent_noop` e la matrice
  // non partiva nemmeno.
  const { deps, finalized } = makeDeps({
    // in_0 vale gia' 1 nel chart finto: la run chiede esattamente quello.
    runs: [{ id: 1, symbol: 'EURUSD', timeframe: '15', input_set: { in_0: 1 } }],
    metricsSeq: [M()],
    metricheFerme: true,
  });
  deps.readStrategyLoading = async () => false;

  const out = await grindSession({
    session_id: 7, entity_id: 'ent1', period_start: '2023-01-01', period_end: '2025-01-01',
    recalc_timeout_ms: 50, recalc_stable_checks: 1,
  }, deps);

  assert.equal(out.stopped_reason, null);
  assert.equal(finalized.length, 1);
});

test('il banner "report obsoleto" viene ricercato a OGNI rilettura, non solo dopo il set', async () => {
  // Riprodotto dal vivo il 2026-08-11 (run 1156, "M5 - RR target 3.0"): RR applicato a 3, pannello
  // fermo sui 651 trade della run precedente, nessun banner nella finestra in cui lo cercavamo.
  // Il banner compare ~226 ms dopo il cambio ma puo' arrivare tardi, o il click puo' non atterrare
  // se il pannello si sta ridisegnando: va ritentato a ogni giro di rilettura.
  let chiamate = 0;
  const { deps, finalized } = makeDeps({
    runs: [{ id: 1, symbol: 'EURUSD', timeframe: '15', input_set: { in_0: 9 } }],
    metricsSeq: [M()],
  });
  // Il banner NON se ne va: TradingView continua a dichiarare il report obsoleto. E' questa la
  // condizione che rende sospetta l'identita' dei numeri — non l'identita' in se'.
  deps.attendiReportAggiornato = async () => ({ aggiornato: false, click: 1 });
  // Il pannello si sblocca solo al TERZO tentativo di aggiornamento.
  let sbloccato = false;
  deps.aggiornaReportSeObsoleto = async () => {
    chiamate += 1;
    if (chiamate >= 3) sbloccato = true;
    return { obsoleto: !sbloccato, cliccato: !sbloccato };
  };
  const metriche = () => (sbloccato ? M({ total_trades: 77, net_profit: 4242 }) : M());
  deps.readReportFor = async () => ({ success: true, metrics: metriche() });
  // Anche il pannello deve raccontare la stessa storia, altrimenti le due fonti divergono e la
  // scelta cade sul pannello prima ancora che il ritardo si manifesti.
  deps.readPanelMetrics = async () => ({ success: true, source: 'panel', metrics: metriche() });

  const out = await grindSession({
    session_id: 7, entity_id: 'ent1', period_start: '2023-01-01', period_end: '2025-01-01',
    recalc_timeout_ms: 200, recalc_stable_checks: 1, recalc_step_ms: 10,
  }, deps);

  assert.ok(chiamate >= 3, `il refresh va ritentato: chiamate=${chiamate}`);
  assert.equal(out.stopped_reason, null);
  assert.equal(finalized[0].payload.total_trades, 77);
});

test('report dichiarato ATTUALE + numeri identici = risultato legittimo, non anomalia', async () => {
  // Misurato dal vivo: RR target (Classic) a 1.5, 2 e 3 da' sempre 651 trade, perche' agisce solo
  // in mgmt mode "Classic" che non era attivo. Tre run legittimamente identiche fermavano il grind
  // prima con `stale_metrics`, poi con `silent_noop`. Se TradingView dice che il report e' attuale,
  // il risultato e' valido anche se coincide con quello di prima.
  const { deps, finalized } = makeDeps({
    runs: [{ id: 1, symbol: 'EURUSD', timeframe: '15', input_set: { in_0: 42 } }],
    metricsSeq: [M()],
    metricheFerme: true,
  });
  deps.attendiReportAggiornato = async () => ({ aggiornato: true, click: 1 });
  deps.readStrategyLoading = async () => false; // nessun ricalcolo visibile: lo innesca il pulsante

  const out = await grindSession({
    session_id: 7, entity_id: 'ent1', period_start: '2023-01-01', period_end: '2025-01-01',
    recalc_timeout_ms: 60, recalc_stable_checks: 1, recalc_step_ms: 10,
  }, deps);

  assert.equal(out.stopped_reason, null, 'un risultato identico ma confermato non e un guasto');
  assert.equal(finalized.length, 1);
});

// ── Screenshot: il pannello si massimizza per lo scatto ─────────────────────────────────────────
// Contesto: fino al 2026-08-12 lo scatto usciva col pannello a ~370px su 994 di finestra, e per di
// piu' `captureScreenshot` non riusciva a ritagliarlo (selettori morti) e fotografava tutto lo
// schermo. Risultato: la curva equity era una striscia in un angolo.

const unaRun = () => ({
  runs: [{ id: 1, symbol: 'EURUSD', timeframe: '15', input_set: { in_0: 42 } }],
  metricsSeq: [M()],
});
const opzioni = (over = {}) => ({
  session_id: 7, entity_id: 'ent1', period_start: '2023-01-01', period_end: '2025-01-01',
  recalc_timeout_ms: 60, recalc_stable_checks: 1, recalc_step_ms: 10, ...over,
});

test('lo scatto cade fra la massimizzazione e il ripristino', async () => {
  const { deps, seen } = makeDeps(unaRun());
  await grindSession(opzioni(), deps);
  assert.deepEqual(seen.maximize, ['max', 'scatto', 'normal'],
    'massimizzare DOPO lo scatto non serve a niente: l ordine e tutto');
});

test('un pannello gia massimizzato non viene rimesso a normale', async () => {
  // Se l'utente lavora col tester a tutto schermo, il grind non deve restituirgli un layout diverso
  // da quello che aveva: si ripristina solo cio' che si e' cambiato.
  const { deps, seen } = makeDeps(unaRun());
  deps.setPanelMaximized = async (m) => {
    seen.maximize.push(m ? 'max' : 'normal');
    return { ok: true, prima: 'maximized', mode: 'maximized' };
  };
  await grindSession(opzioni(), deps);
  assert.deepEqual(seen.maximize, ['max', 'scatto']);
});

test('maximize_for_screenshot:false lascia il pannello dov e', async () => {
  const { deps, seen } = makeDeps(unaRun());
  await grindSession(opzioni({ maximize_for_screenshot: false }), deps);
  assert.deepEqual(seen.maximize, ['scatto']);
});

test('il pannello torna normale anche se lo scatto esplode', async () => {
  // Senza il `finally` un errore qui lascerebbe il tester a tutto schermo, coprendo il chart per
  // tutte le run successive — e il pulsante del periodo con lui.
  const { deps, seen } = makeDeps(unaRun());
  deps.captureScreenshot = async () => { throw new Error('CDP giu'); };
  const out = await grindSession(opzioni(), deps);
  assert.deepEqual(seen.maximize, ['max', 'normal']);
  assert.equal(out.stopped_reason?.kind, 'tradingview_unreachable');
});

// ── Console: solo gli eventi, non i passaggi ────────────────────────────────────────────────────
// Tre righe per run x 20 run = 60 messaggi nella chat dell'operatore, dove restano per sempre.

test('di default la console vede solo la run conclusa', async () => {
  const { deps, seen } = makeDeps(unaRun());
  deps.attendiReportAggiornato = async () => ({ aggiornato: true, click: 1 });
  await grindSession(opzioni(), deps);

  assert.equal(seen.progress.length, 1, `una riga per run, non tre: ${JSON.stringify(seen.progress)}`);
  assert.match(seen.progress[0], /^✔ run 1: /);
  assert.ok(!seen.progress.some((m) => /applico gli input|report obsoleto/.test(m)));
});

test('verbose riaccende la diagnostica passo-passo', async () => {
  // La diagnostica che serviva a inseguire i difetti del 2026-08-11 resta disponibile: e' spenta,
  // non rimossa.
  const { deps, seen } = makeDeps(unaRun());
  deps.attendiReportAggiornato = async () => ({ aggiornato: true, click: 1 });
  await grindSession(opzioni({ verbose: true }), deps);

  assert.ok(seen.progress.some((m) => /applico gli input/.test(m)));
  assert.ok(seen.progress.some((m) => /report obsoleto/.test(m)));
  assert.ok(seen.progress.some((m) => /^✔ run 1: /.test(m)));
});

test('gli stop restano visibili anche in modalita compatta', async () => {
  // Silenziare i passaggi non deve silenziare i guasti: e' la differenza fra meno rumore e meno
  // informazione.
  const { deps, seen } = makeDeps({
    runs: [{ id: 1, symbol: 'EURUSD', timeframe: '15', input_set: { in_999: 1 } }],
    metricsSeq: [M()],
  });
  deps.setInputs = async () => ({ updated_inputs: {}, missing: ['in_999'] });
  const out = await grindSession(opzioni(), deps);

  assert.equal(out.stopped_reason?.kind, 'inputs_not_applied');
  assert.ok(seen.progress.some((m) => /^⛔ run 1:/.test(m)), JSON.stringify(seen.progress));
});

// ── Nessun digest di sessione ───────────────────────────────────────────────────────────────────
// Le sessioni manuali non esistono piu': l'endpoint digest e' stato rimosso dalla piattaforma e il
// grind non lo chiama. I rows restano completi con le loro metriche.

test('il ritorno non ha digest ne digest_error e sessionDigest non viene chiamato', async () => {
  const { deps } = makeDeps(unaRun());
  let chiamato = false;
  deps.api.sessionDigest = async () => { chiamato = true; throw new Error('404'); };
  const out = await grindSession(opzioni(), deps);
  assert.equal(chiamato, false);
  assert.equal('digest' in out, false);
  assert.equal('digest_error' in out, false);
});

test('i rows restano completi con le metriche', async () => {
  const { deps } = makeDeps(unaRun());
  const out = await grindSession(opzioni(), deps);
  assert.ok('profit_factor' in out.rows[0], JSON.stringify(out.rows[0]));
  assert.ok('trades' in out.rows[0]);
});

test('una run fallita tiene il suo errore anche col digest allegato', async () => {
  // I fallimenti NON sono nel digest: una run fallita non produce un backtest, quindi in `moves`
  // non compare. Se lo sfoltimento li toccasse, il motivo del fallimento sparirebbe.
  const { deps } = makeDeps({
    runs: [{ id: 1, symbol: 'EURUSD', timeframe: '15', input_set: { in_0: 42 } }],
    metricsSeq: [M()],
  });
  deps.captureScreenshot = async () => ({ file_path: null });
  const out = await grindSession(opzioni(), deps);

  assert.equal(out.rows[0].status, 'failed');
  assert.match(out.rows[0].error, /^tradingview_unreachable: lo scatto/);
});

// ── La corsa fra il banner e il ridisegno del pannello ───────────────────────────────────────────
// Sessione 54 (2026-08-12): 8 coppie CONSECUTIVE di backtest con input diversi e metriche identiche
// al bit. Es. #812 (Impulse Cont Bullish+Bearish) e #813 (Morning Star Soft): pattern completamente
// diversi, stesso identico 334 trade / +8,57%. Tutte le coppie a 7,0 s contro una mediana di 8,0 s.
//
// Il buco era nella regola C4. C4 diceva — giustamente — che due input diversi possono dare lo
// stesso risultato, e che quindi l'identita' non e' una prova di guasto se TradingView dichiara il
// report attuale. Ma il banner e il RIDISEGNO del pannello non sono la stessa cosa: il banner
// sparisce quando il ricalcolo e' finito, il DOM si aggiorna un istante dopo. In quella finestra
// leggevamo i numeri della run precedente e li accettavamo, perche' il banner diceva "attuale".
//
// La distinzione vera non e' "cosa dice il banner" ma "rileggendo, i numeri si muovono?".

test('pannello non ancora ridisegnato: si rilegge anche se il banner dice ATTUALE', async () => {
  const { deps, finalized } = makeDeps({
    runs: [{ id: 1, symbol: 'EURUSD', timeframe: '15', input_set: { in_0: 42 }, label: 'Morning Star' }],
    metricsSeq: [M()],
  });
  deps.attendiReportAggiornato = async () => ({ aggiornato: true, click: 1 });
  // `isLoading()` NON vede il ricalcolo innescato dal pulsante (§4.4): resta false, quindi
  // `waitForRecalc` esaurisce la grace di avvio e torna con le metriche ANCORA vecchie.
  deps.readStrategyLoading = async () => false;

  const vecchio = M({ total_trades: 334, net_profit_percent: 0.0857 });
  const nuovo = M({ total_trades: 91, net_profit_percent: -0.0213 });
  // Il pannello si ridipinge TARDI: dopo che waitForRecalc ha gia' rinunciato. Lo si simula
  // facendolo arrivare solo quando qualcuno torna a guardare (il ciclo di rilettura) — che e'
  // esattamente cio' che il codice deve fare e prima non faceva.
  let ridipinto = false;
  let setFatto = false;
  const setOrig = deps.setInputs;
  deps.setInputs = async (a) => { setFatto = true; return setOrig(a); };
  deps.aggiornaReportSeObsoleto = async () => { if (setFatto) ridipinto = true; return { obsoleto: false, cliccato: false }; };
  deps.readPanelMetrics = async () => ({ success: true, source: 'panel', metrics: ridipinto ? nuovo : vecchio });
  deps.readReportFor = async () => ({ success: true, metrics: ridipinto ? nuovo : vecchio });

  const out = await grindSession(opzioni(), deps);

  assert.equal(out.stopped_reason, null);
  assert.equal(finalized.length, 1);
  assert.equal(finalized[0].payload.total_trades, 91, 'deve finalizzare i numeri NUOVI, non quelli della run prima');
});

test('identita che resiste alla rilettura resta un dato, non un guasto', async () => {
  // Il rovescio: se anche rileggendo i numeri non si muovono E il banner dice attuale, l'identita'
  // e' legittima (RR target 1.5/2/3 -> sempre 651 trade, perche' agisce solo in mgmt mode Classic).
  // Questa e' la regola C4, e deve continuare a valere: il costo di un falso allarme e' una matrice
  // interrotta e un utente che non sa piu' a cosa credere.
  const { deps, finalized } = makeDeps({
    runs: [{ id: 1, symbol: 'EURUSD', timeframe: '15', input_set: { in_0: 42 } }],
    metricsSeq: [M()],
    metricheFerme: true,
  });
  deps.attendiReportAggiornato = async () => ({ aggiornato: true, click: 1 });
  deps.readStrategyLoading = async () => false;

  const out = await grindSession(opzioni(), deps);

  assert.equal(out.stopped_reason, null, 'un risultato identico ma confermato non e un guasto');
  assert.equal(finalized.length, 1);
});

// --- Cambio di MERCATO col banner "attuale" (incidente #257, 2026-11-03) ----------------------
// Sessione 33, run 130: il chart passa da TVC:DJI 15m (ultima run della sessione 32) a
// CME_MINI:ES1! 5m, input_set vuoto. TradingView dichiara il report attuale, il pannello resta sui
// numeri di DJI: 68 trade, -2.553,53, PF 0,933, identici al centesimo. Il controllo sul contesto
// c'era, ma scattava solo col banner ancora su — la stessa confusione fra banner e ridisegno che
// la regola C4 ha gia' pagato con gli input (sessione 54). Con un altro symbol l'identita' non e'
// sospetta: e' impossibile.

test('cambio di symbol + pannello fermo + banner ATTUALE = stale, non un backtest', async () => {
  const { deps, finalized } = makeDeps({
    runs: [{ id: 130, symbol: 'CME_MINI:ES1!', timeframe: '5', input_set: {}, period_start: '2020-01-01', period_end: '2023-12-08' }],
    metricsSeq: [M()],
  });
  deps.attendiReportAggiornato = async () => ({ aggiornato: true, click: 1 });
  deps.readStrategyLoading = async () => false;
  const dji = M({ total_trades: 68, net_profit: -2553.53 });
  deps.readPanelMetrics = async () => ({ success: true, source: 'panel', metrics: dji });
  deps.readReportFor = async () => ({ success: true, metrics: dji });

  const out = await grindSession({
    session_id: 33, entity_id: 'ent1', period_start: '2020-01-01', period_end: '2023-12-08',
    recalc_timeout_ms: 50, recalc_stable_checks: 1, recalc_step_ms: 1,
  }, deps);

  assert.equal(out.stopped_reason?.kind, 'stale_metrics');
  assert.equal(finalized.length, 0, 'i numeri di DJI non devono finire sotto l etichetta ES1!');
});

// Incidente #259 (sessione 33, run 135): la run porta un input_set (margine 5%) che e' GIA' sul
// chart dalla run prima. Cambia solo il timeframe, 15m -> 5m, e il pannello resta sui numeri del
// 15m. La fotografia pre-contesto si prendeva solo per le run a input_set vuoto, quindi qui non
// c'era: #259 e' uscito identico a #258.
test('input_set gia applicato + cambio di timeframe + pannello fermo = stale', async () => {
  const { deps, finalized } = makeDeps({
    runs: [{ id: 135, symbol: 'EURUSD', timeframe: '5', input_set: { in_0: 1 }, period_start: '2020-01-01', period_end: '2023-12-08' }],
    metricsSeq: [M()],
  });
  deps.attendiReportAggiornato = async () => ({ aggiornato: true, click: 1 });
  deps.readStrategyLoading = async () => false;
  const es15 = M({ total_trades: 14, net_profit: -78910 });
  deps.readPanelMetrics = async () => ({ success: true, source: 'panel', metrics: es15 });
  deps.readReportFor = async () => ({ success: true, metrics: es15 });

  const out = await grindSession({
    session_id: 33, entity_id: 'ent1', period_start: '2020-01-01', period_end: '2023-12-08',
    recalc_timeout_ms: 50, recalc_stable_checks: 1, recalc_step_ms: 1,
  }, deps);

  assert.equal(out.stopped_reason?.kind, 'stale_metrics');
  assert.equal(finalized.length, 0, 'i numeri del 15m non devono finire sotto l etichetta 5m');
});

test('cambio di symbol + pannello che si ridisegna in ritardo: si registrano i numeri nuovi', async () => {
  const { deps, finalized } = makeDeps({
    runs: [{ id: 130, symbol: 'CME_MINI:ES1!', timeframe: '5', input_set: {}, period_start: '2020-01-01', period_end: '2023-12-08' }],
    metricsSeq: [M()],
  });
  deps.attendiReportAggiornato = async () => ({ aggiornato: true, click: 1 });
  deps.readStrategyLoading = async () => false;
  const dji = M({ total_trades: 68, net_profit: -2553.53 });
  const es = M({ total_trades: 412, net_profit: 8120.4 });
  // Il ridisegno arriva solo quando qualcuno torna a guardare: il primo giro di rilettura.
  let riletture = 0;
  deps.aggiornaReportSeObsoleto = async () => { riletture += 1; return { obsoleto: false, cliccato: false }; };
  const pannello = () => (riletture >= 2 ? es : dji);
  deps.readPanelMetrics = async () => ({ success: true, source: 'panel', metrics: pannello() });
  deps.readReportFor = async () => ({ success: true, metrics: pannello() });

  const out = await grindSession({
    session_id: 33, entity_id: 'ent1', period_start: '2020-01-01', period_end: '2023-12-08',
    recalc_timeout_ms: 50, recalc_stable_checks: 1, recalc_step_ms: 1,
  }, deps);

  assert.equal(out.stopped_reason, null);
  assert.equal(finalized.length, 1);
  assert.equal(finalized[0].payload.total_trades, 412);
});

// ─────────────────────────────────────────────────────────────────────────────
// Lo stato d'errore della strategia: guardarlo, invece di consigliare a un umano
// di guardarlo.
//
// Sessione 66, 2026-08-24. La strategia era in `Can't parse pine` — errore di
// RUNTIME, non di compilazione: il sorgente compila, ma il ricalcolo non parte e
// il report non esiste. Il grind ha macinato tre run, tutte a zero trade, e si e'
// fermato col motivo `zero_trades_systemic`: «non e' il periodo, e' la
// configurazione». Falso. Non era ne' l'uno ne' l'altra, e quella frase ha mandato
// a diagnosticare leva e size — dalla parte opposta.
//
// Lo stato era leggibile per tutto il tempo: `study.status()` ritorna `type: 3`
// con `errorDescription.error`. Costava una chiamata, prima della run 1.
// ─────────────────────────────────────────────────────────────────────────────

test('una strategia in errore di runtime ferma il grind PRIMA della prima run', async () => {
  const { deps, finalized } = makeDeps({
    runs: [
      { id: 1, symbol: 'EURUSD', timeframe: '15', input_set: { in_0: 2 }, label: 'controllo' },
      { id: 2, symbol: 'EURUSD', timeframe: '15', input_set: { in_0: 3 }, label: 'b' },
    ],
    metricsSeq: [M(), M({ net_profit: 200 })],
  });
  deps.readStudyStatus = async () => ({ ok: false, type: 3, error: "Can't parse pine" });

  const out = await grindSession({
    session_id: 7, entity_id: 'ent1',
    period_start: '2023-01-01', period_end: '2025-01-01',
    recalc_timeout_ms: 50, recalc_stable_checks: 1,
  }, deps);

  assert.equal(out.executed, 0);
  assert.equal(out.failed, 0, 'nessuna run va marcata failed: non e\' colpa loro');
  assert.equal(finalized.length, 0);
  assert.equal(out.stopped_reason.kind, 'study_runtime_error');
  // Il motivo deve riportare l'errore VERO, non una supposizione sulla configurazione.
  assert.match(out.stopped_reason.detail, /Can't parse pine/);
  assert.doesNotMatch(out.stopped_reason.detail, /e' la configurazione/);
});

test('lo stato illeggibile non blocca il grind: in dubbio si prosegue', async () => {
  const { deps, finalized } = makeDeps({
    runs: [{ id: 1, symbol: 'EURUSD', timeframe: '15', input_set: { in_0: 2 } }],
    metricsSeq: [M(), M({ net_profit: 200 })],
  });
  // TradingView cambia le sue API interne senza avvisare: se un giorno `status()` non
  // c'e' piu', questa guardia deve degradare a nulla — non fermare una matrice sana.
  deps.readStudyStatus = async () => { throw new Error('no such method'); };

  const out = await grindSession({
    session_id: 7, entity_id: 'ent1',
    period_start: '2023-01-01', period_end: '2025-01-01',
    recalc_timeout_ms: 50, recalc_stable_checks: 1,
  }, deps);

  assert.equal(out.executed, 1);
  assert.equal(out.stopped_reason, null);
  assert.equal(finalized.length, 1);
});

test('il finalize porta applied_inputs: id, tipo e valore di TUTTO cio che era sul chart', async () => {
  const { deps, finalized } = makeDeps({
    runs: [{ id: 1, symbol: 'EURUSD', timeframe: '15', input_set: { in_0: 2 }, label: 'a' }],
    metricsSeq: [M(), M({ net_profit: 200 })],
  });
  await grindSession({
    session_id: 7, entity_id: 'ent1',
    period_start: '2023-01-01', period_end: '2025-01-01',
    recalc_timeout_ms: 50, recalc_stable_checks: 1,
  }, deps);

  const applied = finalized[0].payload.applied_inputs;
  // Per ID, non per nome: e' la chiave con cui si riapplica una configurazione.
  assert.deepEqual(applied['in_0'], { name: 'Risk/Reward', type: 'float', value: 2, block: 'logic' });
  // E le Proprieta' sono nell'archivio, dove `inputs` non le ha mai avute.
  assert.equal(applied['in_40'].block, 'property');
  assert.equal(applied['in_40'].value, 10000);
  // I valori sono quelli RILETTI dal chart dopo il set, come per `inputs`: l'archivio e' una
  // misura, non una copia di cio' che era stato chiesto.
  assert.equal(finalized[0].payload.inputs['Risk/Reward'], 2);
});

// ── Varianti di costo: run per id, commissione per id, verifica del rate, controllo 0 ──────────

const INFO_COSTI = [
  { id: 'in_0', name: 'Risk/Reward', type: 'float', group: 'Ingressi' },
  { id: 'in_40', name: 'Initial Capital', type: 'float', group: null },
  { id: 'in_43', name: 'Commission Type', type: 'text', group: null },
  { id: 'in_44', name: 'Commission Value', type: 'float', group: null },
];

function makeCostDeps({ runsById, parent, commissione, metricsSeq }) {
  const base = makeDeps({ runs: [], metricsSeq });
  const seen = base.seen;
  seen.setInputs = [];
  seen.failed = [];
  let applied = { in_0: 1, in_40: 10000, in_43: 'percent', in_44: 0.5 };
  const deps = {
    ...base.deps,
    api: {
      ...base.deps.api,
      nextRun: async () => { throw new Error('nextRun NON va chiamato con run_ids'); },
      getRun: async (id) => runsById[id] ?? null,
      getBacktest: async (id) => (id === parent.id ? parent : null),
      markFailed: async (id, err) => { seen.failed.push({ id, err }); return {}; },
    },
    readInputsInfo: async () => INFO_COSTI,
    readInputValues: async () => ({ ...applied }),
    setInputs: async ({ inputs }) => { seen.setInputs.push(inputs); applied = { ...applied, ...inputs }; return base.deps.setInputs({ inputs }); },
    readCommissionFor: async () => commissione(applied),
    getChartState: async () => ({ symbol: 'NDQ', resolution: '15', studies: [{ id: 'ent-1', name: 'Index Grow Test Claude' }] }),
  };
  return { deps, seen, finalized: base.finalized, applied: () => applied };
}

const RUN_0 = { id: 1703, status: 'pending', symbol: 'NDQ', timeframe: '15', input_set: { in_0: 2 }, label: 'Controllo — commissione 0', parent_backtest_id: 1056,
  cost_params: { commission_type: 'cash_per_contract', commission_per_lot: 0, commission_per_contract: 0, contract_size: 1, market_preset: 'index_cfd' } };
const RUN_2 = { id: 1704, status: 'pending', symbol: 'NDQ', timeframe: '15', input_set: { in_0: 2 }, label: 'Commissioni 2 $/lotto', parent_backtest_id: 1056,
  cost_params: { commission_type: 'cash_per_contract', commission_per_lot: 2, commission_per_contract: 2, contract_size: 1, market_preset: 'index_cfd' } };
const PADRE = { id: 1056, total_trades: 20, net_profit: 100, strategy_name: 'Index Grow Test Claude' };

test('run_ids: esegue le run per id, imposta Commission Type/Value per id e ripristina alla fine', async () => {
  const { deps, seen, finalized, applied } = makeCostDeps({
    runsById: { 1703: RUN_0, 1704: RUN_2 }, parent: PADRE,
    commissione: (a) => ({ success: true, commission_paid: a.in_44 * 20 * 2, filled_qty_sum: 40, fills: 40 }),
    // Il fake avanza di un valore a ogni set: baseline (50) → controllo (100 = il padre) → 2 $/lotto (20).
    // La baseline DEVE differire dal padre, altrimenti il grind vede metriche ferme e rilegge a vuoto.
    metricsSeq: [M({ total_trades: 20, net_profit: 50 }), M({ total_trades: 20, net_profit: 100 }), M({ total_trades: 20, net_profit: 20 })],
  });
  const out = await grindSession({ session_id: 68, run_ids: [1703, 1704], strategy_name: 'Index Grow Test Claude', command_id: 1 }, deps);
  assert.equal(out.executed, 2, JSON.stringify(out));
  assert.equal(finalized.length, 2);
  // la commissione entra nel set insieme agli input di logica, per id
  const primo = seen.setInputs.find((s) => 'in_43' in s);
  assert.equal(primo.in_43, 'cash_per_contract');
  assert.equal(primo.in_44, 0);
  assert.equal(seen.setInputs.find((s) => s.in_44 === 2).in_0, 2);
  // extra_metrics della variante porta la commissione applicata e misurata
  const em = finalized[1].payload.extra_metrics;
  assert.equal(em.commission_per_lot, 2);
  assert.equal(em.commission_per_contract, 2);
  assert.equal(em.commission_paid, 80);
  assert.equal(em.implied_rate, 2);
  // ripristino dallo snapshot: com'era prima, non "0"
  assert.equal(applied().in_43, 'percent');
  assert.equal(applied().in_44, 0.5);
  assert.equal(out.commission_restored, true);
  // i rows delle varianti restano completi (non stanno nel digest)
  const riga = out.rows.find((r) => r.run_id === 1704);
  assert.equal(riga.commission_per_lot, 2);
  assert.equal(riga.net_profit, 20);
});

test('run_ids: rate implicito che non torna → quella variante failed, il giro prosegue', async () => {
  const RUN_3 = { ...RUN_2, id: 1705, label: 'Commissioni 3 $/lotto', cost_params: { ...RUN_2.cost_params, commission_per_lot: 3, commission_per_contract: 3 } };
  const { deps, seen } = makeCostDeps({
    runsById: { 1704: RUN_2, 1705: RUN_3 }, parent: PADRE,
    // TV "non applica" la 2 (paga 0) ma applica la 3
    commissione: (a) => ({ success: true, commission_paid: a.in_44 === 2 ? 0 : a.in_44 * 40, filled_qty_sum: 40, fills: 40 }),
    metricsSeq: [M(), M({ net_profit: 90 }), M({ net_profit: 80 }), M({ net_profit: 70 })],
  });
  const out = await grindSession({ session_id: 68, run_ids: [1704, 1705], entity_id: 'ent-1' }, deps);
  assert.equal(out.failed, 1);
  assert.equal(out.executed, 1);
  assert.equal(out.stopped_reason, null);
  assert.match(seen.failed.find((f) => f.id === 1704).err, /commission_rate_mismatch: rate implicito 0 invece di 2/);
});

test('run_ids: controllo 0 che non riproduce il padre → tutta la batch failed e stop', async () => {
  const { deps, seen, applied } = makeCostDeps({
    runsById: { 1703: RUN_0, 1704: RUN_2 }, parent: { ...PADRE, total_trades: 25 },
    commissione: () => ({ success: true, commission_paid: 0, filled_qty_sum: 40, fills: 40 }),
    metricsSeq: [M({ total_trades: 20 }), M({ total_trades: 20, net_profit: 101 })],
  });
  const out = await grindSession({ session_id: 68, run_ids: [1703, 1704], entity_id: 'ent-1' }, deps);
  assert.equal(out.executed, 0);
  assert.equal(out.stopped_reason.kind, 'control_run_mismatch');
  assert.match(out.stopped_reason.detail, /20 trade contro 25/);
  assert.deepEqual(seen.failed.map((f) => f.id).sort(), [1703, 1704]);
  assert.match(seen.failed.find((f) => f.id === 1704).err, /control_run_mismatch/);
  // anche dopo l'abort della batch le Proprieta tornano com'erano
  assert.equal(applied().in_44, 0.5);
  assert.equal(applied().in_43, 'percent');
});

test('run_ids: controllo 0 con padre non leggibile → solo quella run failed (unverifiable), la batch prosegue', async () => {
  const { deps, seen } = makeCostDeps({
    runsById: { 1703: RUN_0, 1704: RUN_2 }, parent: { id: 1056, strategy_name: 'Index Grow Test Claude' },
    commissione: (a) => ({ success: true, commission_paid: a.in_44 * 40, filled_qty_sum: 40, fills: 40 }),
    metricsSeq: [M({ net_profit: 50 }), M({ net_profit: 100 }), M({ net_profit: 20 })],
  });
  const out = await grindSession({ session_id: 68, run_ids: [1703, 1704], entity_id: 'ent-1' }, deps);
  assert.equal(out.stopped_reason, null);
  assert.equal(out.executed, 1);
  assert.equal(out.failed, 1);
  assert.match(seen.failed.find((f) => f.id === 1703).err, /control_run_unverifiable/);
  assert.equal(seen.failed.some((f) => f.id === 1704), false);
});

test('run_ids: una run non pending si salta con nota, senza toccare il chart', async () => {
  const { deps, seen, finalized } = makeCostDeps({
    runsById: { 1704: { ...RUN_2, status: 'done' } }, parent: PADRE,
    commissione: () => ({ success: true, commission_paid: 0, filled_qty_sum: 0, fills: 0 }),
    metricsSeq: [M()],
  });
  const out = await grindSession({ session_id: 68, run_ids: [1704], entity_id: 'ent-1' }, deps);
  assert.equal(finalized.length, 0);
  assert.equal(out.executed, 0);
  assert.ok(seen.progress.some((p) => /1704.*done.*salto/.test(p)), seen.progress.join('|'));
});

test('strategy_name risolve entity_id dal chart quando entity_id manca; nome assente → errore tipizzato', async () => {
  const { deps } = makeCostDeps({ runsById: {}, parent: PADRE, commissione: () => ({}), metricsSeq: [M()] });
  await assert.rejects(
    () => grindSession({ session_id: 68, run_ids: [], strategy_name: 'Altra' }, deps),
    /strategy_not_on_chart/
  );
  const out = await grindSession({ session_id: 68, run_ids: [], strategy_name: 'index grow test claude' }, deps);
  assert.equal(out.entity_id, 'ent-1');
});

test('senza cost_params una run per id si esegue come una run ordinaria (nessun set di commissione)', async () => {
  const ORD = { id: 9, status: 'pending', symbol: 'NDQ', timeframe: '15', input_set: { in_0: 3 }, label: 'x' };
  const { deps, seen, finalized } = makeCostDeps({ runsById: { 9: ORD }, parent: PADRE, commissione: () => { throw new Error('non va letta'); }, metricsSeq: [M(), M({ net_profit: 5 })] });
  const out = await grindSession({ session_id: 68, run_ids: [9], entity_id: 'ent-1' }, deps);
  assert.equal(out.executed, 1);
  assert.equal(finalized.length, 1);
  assert.ok(seen.setInputs.every((s) => !('in_43' in s)));
  assert.equal(out.commission_restored, undefined);
});

test('run_ids: senza "Commission Type"/"Commission Value" fra gli input la variante si ferma PRIMA di toccare il chart', async () => {
  const { deps, seen, finalized } = makeCostDeps({
    runsById: { 1704: RUN_2 }, parent: PADRE,
    commissione: () => { throw new Error('non va letta'); },
    metricsSeq: [M()],
  });
  deps.readInputsInfo = async () => INFO_COSTI.filter((i) => i.id !== 'in_43' && i.id !== 'in_44');
  const out = await grindSession({ session_id: 68, run_ids: [1704], entity_id: 'ent-1' }, deps);
  assert.equal(out.stopped_reason.kind, 'commission_ids_not_found');
  assert.equal(out.executed, 0);
  assert.equal(finalized.length, 0);
  assert.equal(seen.setInputs.length, 0);
  assert.match(seen.failed.find((f) => f.id === 1704).err, /commission_ids_not_found/);
  assert.equal(out.commission_restored, undefined);
});

test('run_ids: commissioni non leggibili dal report → quella variante failed, il giro prosegue e le Proprieta tornano', async () => {
  const { deps, seen, applied } = makeCostDeps({
    runsById: { 1704: RUN_2 }, parent: PADRE,
    commissione: () => ({ success: false, error: 'reportData null' }),
    metricsSeq: [M(), M({ net_profit: 90 })],
  });
  const out = await grindSession({ session_id: 68, run_ids: [1704], entity_id: 'ent-1' }, deps);
  assert.equal(out.stopped_reason, null);
  assert.equal(out.executed, 0);
  assert.equal(out.failed, 1);
  assert.match(seen.failed.find((f) => f.id === 1704).err, /commission_unreadable: reportData null/);
  assert.equal(out.commission_restored, true);
  assert.equal(applied().in_43, 'percent');
  assert.equal(applied().in_44, 0.5);
});

test('run_ids: getRun che lancia su un id non esce dal grind: si salta con nota e le Proprieta tornano comunque', async () => {
  const { deps, seen, applied } = makeCostDeps({
    runsById: { 1703: RUN_0 }, parent: PADRE,
    commissione: () => ({ success: true, commission_paid: 0, filled_qty_sum: 40, fills: 40 }),
    metricsSeq: [M({ net_profit: 50 }), M({ net_profit: 100 })],
  });
  const getRunOk = deps.api.getRun;
  deps.api.getRun = async (id) => { if (id === 1704) throw new Error('HTTP 404'); return getRunOk(id); };
  const out = await grindSession({ session_id: 68, run_ids: [1703, 1704], entity_id: 'ent-1' }, deps);
  assert.equal(out.executed, 1);
  assert.equal(out.stopped_reason, null);
  assert.ok(seen.progress.some((p) => /1704.*non leggibile.*HTTP 404.*salto/.test(p)), seen.progress.join('|'));
  assert.equal(out.commission_restored, true);
  assert.equal(applied().in_43, 'percent');
  assert.equal(applied().in_44, 0.5);
});

test('run_ids: cost_params con commission_per_contract non numerico → solo quella run failed, chart intatto', async () => {
  const ROTTA = { ...RUN_2, id: 1706, cost_params: { ...RUN_2.cost_params, commission_per_contract: 'abc' } };
  const { deps, seen, finalized } = makeCostDeps({
    runsById: { 1706: ROTTA, 1704: RUN_2 }, parent: PADRE,
    commissione: (a) => ({ success: true, commission_paid: a.in_44 * 40, filled_qty_sum: 40, fills: 40 }),
    metricsSeq: [M(), M({ net_profit: 90 })],
  });
  const out = await grindSession({ session_id: 68, run_ids: [1706, 1704], entity_id: 'ent-1' }, deps);
  assert.equal(out.stopped_reason, null);
  assert.equal(out.failed, 1);
  assert.equal(out.executed, 1);
  assert.equal(finalized.length, 1);
  assert.equal(finalized[0].runId, 1704);
  assert.match(seen.failed.find((f) => f.id === 1706).err, /cost_params_invalid: commission_per_contract non numerico/);
  // la run rotta non ha toccato il chart: l'unico set di commissione e' quello della 1704
  // (il secondo set con in_43 e' il ripristino dello snapshot, a 'percent')
  assert.equal(seen.setInputs.filter((s) => s.in_43 === 'cash_per_contract').length, 1);
  assert.equal(seen.setInputs.find((s) => s.in_43 === 'cash_per_contract').in_44, 2);
  assert.equal(out.commission_restored, true);
});

test('run_ids: un input_set per NOME (com e copiato dal padre) viene tradotto in id, non rifiutato', async () => {
  const PER_NOME = { ...RUN_2, input_set: { 'Risk/Reward': 4 } };
  const { deps, seen, finalized } = makeCostDeps({
    runsById: { 1704: PER_NOME }, parent: PADRE,
    commissione: (a) => ({ success: true, commission_paid: a.in_44 * 40, filled_qty_sum: 40, fills: 40 }),
    metricsSeq: [M({ net_profit: 50 }), M({ net_profit: 20 })],
  });
  const out = await grindSession({ session_id: 68, run_ids: [1704], entity_id: 'ent-1' }, deps);
  assert.equal(out.executed, 1, JSON.stringify(out.rows));
  assert.equal(finalized.length, 1);
  const set = seen.setInputs.find((x) => 'in_44' in x);
  assert.equal(set.in_0, 4, 'il nome "Risk/Reward" deve diventare in_0');
  assert.equal('Risk/Reward' in set, false, 'nessun nome deve arrivare a setInputs');
});

test('run_ids: un nome che la strategia viva non ha ferma il giro con version_mismatch', async () => {
  const IGNOTO = { ...RUN_2, input_set: { 'Filtro che non esiste': 1 } };
  const { deps, seen } = makeCostDeps({
    runsById: { 1704: IGNOTO }, parent: PADRE,
    commissione: () => { throw new Error('non si deve arrivare a leggere la commissione'); },
    metricsSeq: [M(), M({ net_profit: 9 })],
  });
  const out = await grindSession({ session_id: 68, run_ids: [1704], entity_id: 'ent-1' }, deps);
  assert.equal(out.executed, 0);
  assert.equal(out.stopped_reason.kind, 'version_mismatch');
  assert.match(seen.failed.find((f) => f.id === 1704).err, /Filtro che non esiste/);
});

// Zero trade e strategia rotta sono indistinguibili da fuori: la differenza si chiede.
// Applicare un input PUO' rompere lo studio a meta' matrice, quindi il controllo di inizio giro
// non basta (#1050, 2026-09-04: "Can't parse pine" dopo il set).
test('zero trade con la strategia rotta: si ferma col motivo vero, non con "e la configurazione"', async () => {
  const { deps, seen } = makeDeps({
    runs: [{ id: 1, symbol: 'EURUSD', timeframe: '15', input_set: { in_0: 2 }, label: 'a' }],
    metricsSeq: [M(), M({ total_trades: 0, net_profit: 0 })],
  });
  let scritto = false;
  const setOrig = deps.setInputs;
  deps.setInputs = async (a) => { scritto = true; return setOrig(a); };
  deps.readStudyStatus = async () => (scritto ? { ok: false, type: 3, error: "Can't parse pine" } : { ok: true, type: 0 });
  const out = await grindSession({ session_id: 1, entity_id: 'ent-1', period_start: '2025-01-01', period_end: '2025-12-31' }, deps);
  assert.equal(out.stopped_reason.kind, 'study_runtime_error');
  assert.match(out.stopped_reason.detail, /Can't parse pine/);
  assert.ok(seen.progress.some((p) => /errore di runtime/.test(p)), seen.progress.join('|'));
});

test('zero trade con la strategia sana resta zero_trades e la matrice prosegue', async () => {
  const { deps } = makeDeps({
    runs: [
      { id: 1, symbol: 'EURUSD', timeframe: '15', input_set: { in_0: 2 }, label: 'a' },
      { id: 2, symbol: 'EURUSD', timeframe: '15', input_set: { in_0: 3 }, label: 'b' },
    ],
    metricsSeq: [M(), M({ total_trades: 0, net_profit: 0 }), M({ net_profit: 300 }), M({ net_profit: 400 })],
  });
  const out = await grindSession({ session_id: 1, entity_id: 'ent-1', period_start: '2025-01-01', period_end: '2025-12-31' }, deps);
  assert.equal(out.stopped_reason, null, JSON.stringify(out.rows));
  assert.equal(out.rows.find((r) => r.run_id === 1).error, 'zero_trades');
  assert.equal(out.executed, 1);
});

// ---- measure_timing: la scomposizione del tempo di ogni run ----------------------------------
// Orologio finto: avanza solo quando uno stub lo fa avanzare, cosi' ogni fase ha un valore noto.
const OPT_TEMPO = { session_id: 1, entity_id: 'ent-1', period_start: '2025-01-01', period_end: '2025-12-31', recalc_timeout_ms: 50, recalc_stable_checks: 1 };
const sommaFasi = (r) => Object.values(r.fasi).reduce((a, b) => a + b, 0);

function conOrologio(deps) {
  const orologio = { t: 0 };
  deps.now = () => orologio.t;
  const scatto = deps.captureScreenshot;
  deps.captureScreenshot = async (a) => { orologio.t += 1300; return scatto(a); };
  const fin = deps.api.finalize;
  deps.api.finalize = async (...a) => { orologio.t += 400; return fin(...a); };
  const set = deps.setInputs;
  deps.setInputs = async (a) => { orologio.t += 200; return set(a); };
  const att = deps.attendiReportAggiornato;
  deps.attendiReportAggiornato = async (a) => { orologio.t += 3000; return att(a); };
  return orologio;
}

const dueRun = () => ([
  { id: 1, symbol: 'EURUSD', timeframe: '15', input_set: { in_0: 2 }, label: 'a' },
  { id: 2, symbol: 'EURUSD', timeframe: '15', input_set: { in_0: 3 }, label: 'b' },
]);

test('measure_timing scompone ogni run e la somma delle fasi e\' il totale', async () => {
  const { deps } = makeDeps({ runs: dueRun(), metricsSeq: [M(), M({ net_profit: 200 }), M({ net_profit: 300 })] });
  conOrologio(deps);
  const out = await grindSession({ ...OPT_TEMPO, measure_timing: true }, deps);
  assert.equal(out.executed, 2);
  assert.equal(out.timing.unita, 'ms');
  assert.equal(out.timing.run.length, 2);
  const r0 = out.timing.run[0];
  assert.equal(r0.fasi.screenshot, 1300);
  assert.equal(r0.fasi.salvataggio, 400);
  assert.equal(r0.fasi.input, 200);
  assert.equal(r0.fasi.report, 3000);
  for (const r of out.timing.run) assert.equal(sommaFasi(r), r.totale_ms);
  assert.ok(out.timing.mediane_done.salvataggio >= 1700);
});

test('senza measure_timing il ritorno non cambia e non c\'e\' nessun progress in piu\'', async () => {
  const a = makeDeps({ runs: dueRun(), metricsSeq: [M(), M({ net_profit: 200 }), M({ net_profit: 300 })] });
  conOrologio(a.deps);
  const senza = await grindSession({ ...OPT_TEMPO }, a.deps);
  const b = makeDeps({ runs: dueRun(), metricsSeq: [M(), M({ net_profit: 200 }), M({ net_profit: 300 })] });
  conOrologio(b.deps);
  const con = await grindSession({ ...OPT_TEMPO, measure_timing: true }, b.deps);
  assert.equal('timing' in senza, false);
  assert.deepEqual(a.seen.progress, b.seen.progress);
  const { timing, ...resto } = con;
  assert.deepEqual(resto, senza);
});

test('una run a zero trade ha il suo record ma non entra nelle mediane', async () => {
  const { deps } = makeDeps({
    runs: dueRun(),
    metricsSeq: [M(), M({ total_trades: 0, net_profit: 0 }), M({ net_profit: 300 }), M({ net_profit: 400 })],
  });
  conOrologio(deps);
  const out = await grindSession({ ...OPT_TEMPO, measure_timing: true }, deps);
  assert.equal(out.timing.run.length, 2);
  assert.equal(out.timing.run[0].esito, 'failed');
  assert.equal(out.timing.run[1].esito, 'done');
  assert.equal(out.timing.mediane_done.totale, out.timing.run[1].totale_ms);
});

test('un\'eccezione a meta\' run chiude comunque il record', async () => {
  const { deps } = makeDeps({ runs: dueRun(), metricsSeq: [M(), M({ net_profit: 200 })] });
  conOrologio(deps);
  deps.setInputs = async () => { throw new Error('CDP giu'); };
  const out = await grindSession({ ...OPT_TEMPO, measure_timing: true }, deps);
  assert.equal(out.stopped_reason.kind, 'tradingview_unreachable');
  assert.equal(out.timing.run.length, 1);
  assert.equal(out.timing.run[0].esito, 'failed');
  assert.equal(sommaFasi(out.timing.run[0]), out.timing.run[0].totale_ms);
});

test('coda vuota: nessun record e nessuna mediana', async () => {
  const { deps } = makeDeps({ runs: [], metricsSeq: [M()] });
  conOrologio(deps);
  const out = await grindSession({ ...OPT_TEMPO, measure_timing: true }, deps);
  assert.deepEqual(out.timing.run, []);
  assert.equal(out.timing.mediane_done, null);
});

test('le righe restano complete e i tempi si riassumono su di esse', async () => {
  const { deps } = makeDeps({ runs: [dueRun()[0]], metricsSeq: [M(), M({ net_profit: 200 })] });
  conOrologio(deps);
  const out = await grindSession({ ...OPT_TEMPO, measure_timing: true }, deps);
  assert.equal('trades' in out.rows[0], true);
  assert.equal(out.timing.run[0].esito, 'done');
});

// --- La versione della strategia (`expected_version`) --------------------------------

const ATTESA = { id: 16, version_number: '1.6.0' };
const runMisura = (over = {}) => ({ id: 1, symbol: 'EURUSD', timeframe: '15', input_set: { in_0: 2 }, label: 'a', expected_version: ATTESA, ...over });
const sequenza = [M(), M({ net_profit: 200 }), M({ net_profit: 300 }), M({ net_profit: 400 }), M({ net_profit: 500 })];
const OPZ = { session_id: 7, entity_id: 'ent1', recalc_timeout_ms: 50, recalc_stable_checks: 1, recalc_start_grace_ms: 20 };

/** Registra l'ordine dei passi che contano, con l'entity_id su cui cadono. */
function traccia(deps) {
  const passi = [];
  const avvolgi = (o, nome, dati = () => '') => { const vero = o[nome]; o[nome] = async (...a) => { passi.push(`${nome}${dati(...a)}`); return vero(...a); }; };
  avvolgi(deps.api, 'markRunning'); avvolgi(deps.api, 'markFailed');
  avvolgi(deps, 'setInputs', (a) => `:${a.entity_id}`);
  return passi;
}

test('run di misura su un altra versione: si carica quella giusta prima di segnarla e di ogni input', async () => {
  const { deps, finalized, seen } = makeDeps({ runs: [runMisura(), runMisura({ id: 2, input_set: { in_0: 3 } })], metricsSeq: sequenza });
  const passi = traccia(deps);
  let verifiche = 0;
  deps.verificaVersione = async () => { verifiche += 1; passi.push('verifica'); return { ok: false, script_id: 'USER;a', tv_version: '3.0' }; };
  deps.caricaVersione = async (a) => { passi.push('carica'); assert.equal(a.mantieni_proprieta, true); return { ok: true, entity_id: 'ent2', tv_version: '2.0' }; };
  const out = await grindSession(OPZ, deps);
  assert.deepEqual(passi, ['verifica', 'carica', 'markRunning', 'setInputs:ent2', 'markRunning', 'setInputs:ent2']);
  assert.equal(verifiche, 1, 'una volta per versione, non per run');
  assert.deepEqual([out.executed, out.entity_id, out.version_loaded.version_number, finalized.length], [2, 'ent2', '1.6.0', 2]);
  assert.match(seen.progress.join('\n'), /adesso c'è la 1\.6\.0/);
});

test('versione che non si riesce a mettere: stop senza segnare la run ne in corso ne fallita', async () => {
  const { deps } = makeDeps({ runs: [runMisura()], metricsSeq: sequenza });
  const passi = traccia(deps);
  deps.verificaVersione = async () => ({ ok: false, script_id: 'USER;a', tv_version: '3.0' });
  deps.caricaVersione = async () => ({ ok: false, motivo: 'nessuna versione ha quel codice', assente: true });
  const out = await grindSession(OPZ, deps);
  assert.deepEqual(passi, []);
  assert.deepEqual([out.stopped_reason.kind, out.stopped_reason.run_id, out.executed, out.failed, out.rows.length], ['version_mismatch', 1, 0, 0, 0]);
  assert.match(out.stopped_reason.detail, /della 1\.6\.0, sul grafico c'è un altro codice.*Cosa fare/);
});

test('versione non verificabile: avviso e si misura', async () => {
  const { deps, seen } = makeDeps({ runs: [runMisura()], metricsSeq: sequenza });
  deps.verificaVersione = async () => ({ ok: null, motivo: 'TradingView non risponde' });
  const out = await grindSession(OPZ, deps);
  assert.equal(out.executed, 1);
  assert.match(out.version_warning, /TradingView non risponde/);
  assert.equal(seen.progress.filter((m) => /Non ho potuto verificare/.test(m)).length, 1);
});

// Finalista, verifica e alternative di una ricerca: `load: false`.
const SOLO_VERIFICA = { ...ATTESA, load: false };

test('load false e codice diverso: stop senza caricare, senza toccare gli input e senza segnare la run', async () => {
  const { deps, seen } = makeDeps({ runs: [runMisura({ expected_version: SOLO_VERIFICA }), runMisura({ id: 2, expected_version: SOLO_VERIFICA })], metricsSeq: sequenza });
  const passi = traccia(deps);
  deps.verificaVersione = async () => ({ ok: false, script_id: 'USER;a', tv_version: '3.0' });
  deps.caricaVersione = async () => { throw new Error('non deve essere chiamata'); };
  const out = await grindSession(OPZ, deps);
  assert.deepEqual(passi, []);
  assert.deepEqual([out.stopped_reason.kind, out.stopped_reason.run_id, out.executed, out.failed, out.rows.length, 'version_loaded' in out], ['version_mismatch', 1, 0, 0, 0, false]);
  assert.match(out.stopped_reason.detail, /La campagna è della 1\.6\.0, sul grafico c'è un altro codice.*resta in coda.*Cosa fare.*Proprietà.*input.*rilancia/);
  assert.doesNotMatch(seen.progress.join('\n'), /cerco la/);
});

test('load false: versione giusta verificata una volta sola, non verificabile avvisa e misura', async () => {
  for (const [v, avviso] of [[{ ok: true }, false], [{ ok: null, motivo: 'TradingView non risponde' }, true]]) {
    const { deps } = makeDeps({ runs: [runMisura({ expected_version: SOLO_VERIFICA }), runMisura({ id: 2, input_set: { in_0: 3 }, expected_version: SOLO_VERIFICA })], metricsSeq: sequenza });
    let verifiche = 0;
    deps.verificaVersione = async () => { verifiche += 1; return v; };
    const out = await grindSession(OPZ, deps);
    assert.deepEqual([out.executed, verifiche, 'version_warning' in out], [2, 1, avviso]);
  }
});

test('load true esplicito: si carica come quando il campo manca', async () => {
  const { deps } = makeDeps({ runs: [runMisura({ expected_version: { ...ATTESA, load: true } })], metricsSeq: sequenza });
  deps.verificaVersione = async () => ({ ok: false, script_id: 'USER;a', tv_version: '3.0' });
  deps.caricaVersione = async () => ({ ok: true, entity_id: 'ent2', tv_version: '2.0' });
  const out = await grindSession(OPZ, deps);
  assert.deepEqual([out.executed, out.entity_id], [1, 'ent2']);
});

test('load false e strategia in errore di un altra versione: version_mismatch, niente si carica', async () => {
  const { deps } = makeDeps({ runs: [runMisura({ expected_version: SOLO_VERIFICA })], metricsSeq: sequenza });
  const passi = traccia(deps);
  deps.readStudyStatus = async () => ({ ok: false, type: 3, error: 'rotta' });
  deps.verificaVersione = async () => ({ ok: false, script_id: 'USER;a', tv_version: '3.0' });
  deps.caricaVersione = async () => { throw new Error('non deve essere chiamata'); };
  const out = await grindSession(OPZ, deps);
  assert.deepEqual([out.stopped_reason.kind, passi], ['version_mismatch', []]);
});

test('run senza versione dichiarata (null o assente): la versione non si verifica mai', async () => {
  const { deps } = makeDeps({ runs: [runMisura({ expected_version: null }), { id: 2, symbol: 'EURUSD', timeframe: '15', input_set: { in_0: 3 } }], metricsSeq: sequenza });
  deps.verificaVersione = async () => { throw new Error('non deve essere chiamata'); };
  const out = await grindSession(OPZ, deps);
  assert.deepEqual([out.executed, 'version_loaded' in out, 'version_warning' in out], [2, false, false]);
});

test('strategia in errore: di un altra versione si sostituisce e si misura; negli altri casi resta il fermo di sempre', async () => {
  const prova = async (run, v, { perNome = false } = {}) => {
    const { deps } = makeDeps({ runs: [run], metricsSeq: sequenza });
    const passi = traccia(deps);
    deps.readStudyStatus = async (id) => (id === 'ent1' ? { ok: false, type: 3, error: "Can't parse pine" } : { ok: true, type: 0, error: null });
    const vero = deps.getChartState;
    deps.getChartState = async () => ({ ...await vero(), studies: [{ id: 'ent1', name: 'S', error: "Can't parse pine" }] });
    deps.verificaVersione = async () => { if (!v) throw new Error('non deve essere chiamata'); return v; };
    deps.caricaVersione = async () => ({ ok: true, entity_id: 'ent2', tv_version: '2.0' });
    const { entity_id, ...senzaId } = OPZ;
    return { passi, out: await grindSession(perNome ? { ...senzaId, strategy_name: 'S' } : OPZ, deps) };
  };
  const altra = { ok: false, script_id: 'USER;a', tv_version: '3.0' };
  for (const perNome of [false, true]) {
    const { out, passi } = await prova(runMisura(), altra, { perNome });
    assert.deepEqual([out.stopped_reason, out.executed, out.entity_id], [null, 1, 'ent2']);
    assert.deepEqual(passi, ['markRunning', 'setInputs:ent2']);
  }
  for (const [run, v] of [[runMisura(), { ok: true }], [runMisura(), { ok: null, motivo: 'x' }], [runMisura({ expected_version: null }), null]]) {
    const { out, passi } = await prova(run, v);
    assert.deepEqual([out.stopped_reason.kind, passi], ['study_runtime_error', []]);
    await assert.rejects(prova(run, v, { perNome: true }), /strategy_in_error/);
  }
});

test('strategia in errore e versione giusta che non si riesce a mettere → version_mismatch, run ancora in coda', async () => {
  const { deps } = makeDeps({ runs: [runMisura()], metricsSeq: sequenza });
  const passi = traccia(deps);
  deps.readStudyStatus = async () => ({ ok: false, type: 3, error: 'rotta' });
  deps.verificaVersione = async () => ({ ok: false, script_id: 'USER;a', tv_version: '3.0' });
  deps.caricaVersione = async () => ({ ok: false, motivo: 'nessuna versione ha quel codice', assente: true });
  const out = await grindSession(OPZ, deps);
  assert.deepEqual([out.stopped_reason.kind, out.stopped_reason.run_id, passi], ['version_mismatch', 1, []]);
});

test('preparazione fallita: il grind lancia con il kind e non segna nessuna run', async () => {
  const marcate = [];
  const { deps } = makeDeps({ runs: [{ id: 1, symbol: 'EURUSD', timeframe: '15', input_set: { in_0: 2 }, label: 'a' }], metricsSeq: [M()] });
  deps.api.markRunning = async (id) => { marcate.push(['running', id]); return {}; };
  deps.api.markFailed = async (id) => { marcate.push(['failed', id]); return {}; };
  deps.preparaTradingView = async () => ({ ok: false, error: { kind: 'window_hidden', detail: 'La finestra è nascosta.' } });
  await assert.rejects(
    grindSession({ session_id: 7, entity_id: 'ent1', period_start: '2023-01-01', period_end: '2025-01-01', recalc_timeout_ms: 50, recalc_stable_checks: 1 }, deps),
    (e) => e.kind === 'window_hidden' && /nascosta/.test(e.message),
  );
  assert.deepEqual(marcate, []);
});

test('preparazione con una nota: arriva ad api.progress', async () => {
  const { deps, seen } = makeDeps({ runs: [], metricsSeq: [M()] });
  deps.preparaTradingView = async () => ({ ok: true, nota: 'NOTA-DI-PREPARAZIONE' });
  await grindSession({ session_id: 7, entity_id: 'ent1', command_id: 5, period_start: '2023-01-01', period_end: '2025-01-01', recalc_timeout_ms: 50, recalc_stable_checks: 1 }, deps);
  assert.ok(seen.progress.includes('NOTA-DI-PREPARAZIONE'));
});

// ── Un guasto di TradingView non consuma la run ────────────────────────────────────────────────

test('classeErrore: ambiente, configurazione o esito; il tetto dei tentativi per codice', () => {
  for (const k of ['period_not_applied', 'panel_not_open', 'window_hidden', 'symbol_not_applied', 'timeframe_not_applied', 'report_not_synced', 'stale_metrics', 'deep_backtest_error', 'tradingview_unreachable', 'panel_unreadable', 'baseline_unavailable', 'session_disconnected', 'version_not_loaded']) {
    assert.equal(classeErrore(k), 'ambiente', k);
    assert.equal(tettoTentativi(k), ['report_not_synced', 'deep_backtest_error'].includes(k) ? 1 : 3, k);
  }
  for (const k of ['unknown_input', 'version_mismatch', 'inputs_not_applied', 'readback_mismatch', 'commission_ids_not_found', 'commission_rate_mismatch', 'strategy_not_on_chart', 'study_runtime_error', 'version_code_unavailable']) {
    assert.equal(classeErrore(k), 'configurazione', k);
  }
  for (const k of ['zero_trades', 'runtime_error', 'control_run_mismatch', undefined]) assert.equal(classeErrore(k), 'esito', String(k));
});

/** Una run che TradingView non riesce a mettere sul periodo, e una seconda che non deve partire. */
function guastoPeriodo(extra = {}) {
  const banco = makeDeps({
    runs: [1, 2].map((id) => ({ id, label: `Run ${id}`, symbol: 'EURUSD', timeframe: '15', period_start: '2026-08-04', period_end: '2026-08-11', input_set: {}, ...extra })),
    metricsSeq: [M()],
  });
  const visto = { failed: [], reclaimed: [] };
  banco.deps.setCustomPeriod = async () => ({ applied: false, label: null, from: null, to: null, error: 'dialog non compilabile' });
  banco.deps.api.markFailed = async (id, motivo) => { visto.failed.push({ id, motivo }); return {}; };
  banco.deps.api.reclaimRun = async (id, motivo) => { visto.reclaimed.push({ id, motivo }); return {}; };
  return { ...banco, visto };
}
const GRIND = { session_id: 7, entity_id: 'ent1', recalc_timeout_ms: 50, recalc_stable_checks: 1 };

test('period_not_applied sotto il tetto: la run torna in coda col motivo e il grind si ferma', async () => {
  for (const attempts of [0, 2]) {
    const { deps, visto } = guastoPeriodo({ attempts });
    const out = await grindSession(GRIND, deps);
    assert.deepEqual(visto.failed, [], String(attempts));
    assert.deepEqual(visto.reclaimed.map((r) => r.id), [1], 'la seconda run non parte');
    assert.match(visto.reclaimed[0].motivo, /^period_not_applied: .*rimessa in coda/);
    assert.equal(out.stopped_reason.kind, 'period_not_applied');
    assert.equal(out.stopped_reason.run_id, 1);
    assert.equal(out.failed, 0, 'una run rimessa in coda non e\' una fallita');
    assert.match(out.rows[0].error, /^period_not_applied: .*\(run rimessa in coda\)$/);
  }
});

test('period_not_applied al tetto: la run resta failed', async () => {
  const { deps, visto } = guastoPeriodo({ attempts: 3 });
  const out = await grindSession(GRIND, deps);
  assert.deepEqual(visto.reclaimed, []);
  assert.deepEqual(visto.failed.map((f) => f.id), [1]);
  assert.match(visto.failed[0].motivo, /^period_not_applied: /);
  assert.equal(out.stopped_reason.kind, 'period_not_applied');
});

test('una variante di costo non torna mai in coda: pending bloccherebbe il rilancio', async () => {
  const { deps, visto } = guastoPeriodo({ attempts: 0, parent_backtest_id: 1056, cost_params: RUN_2.cost_params });
  deps.api.getBacktest = async () => PADRE;
  const out = await grindSession(GRIND, deps);
  assert.deepEqual(visto.reclaimed, []);
  assert.deepEqual(visto.failed.map((f) => f.id), [1]);
  assert.equal(out.stopped_reason.kind, 'period_not_applied');
});

test('rimettere in coda non riesce: si prova a segnarla fallita, la diagnosi resta quella vera', async () => {
  // La piattaforma nuova rimette in coda da se' anche un `failed`: allora la riga lo dice.
  for (const [risposta, inCoda] of [[{}, false], [{ data: { status: 'pending' } }, true]]) {
    const { deps, visto } = guastoPeriodo();
    deps.api.reclaimRun = async () => { throw new Error('HTTP 502'); };
    deps.api.markFailed = async (id, motivo) => { visto.failed.push({ id, motivo }); return risposta; };
    const out = await grindSession(GRIND, deps);
    assert.equal(out.stopped_reason.kind, 'period_not_applied');
    assert.deepEqual(visto.failed.map((f) => f.id), [1], 'una volta sola');
    assert.match(visto.failed[0].motivo, /^period_not_applied: /);
    assert.doesNotMatch(out.stopped_reason.detail, /rimasta in corso/);
    assert.equal(out.rows.some((r) => /rimessa in coda/.test(r.error)), inCoda);
  }
});

test('segnarla fallita non riesce: si riprova una volta', async () => {
  const { deps } = guastoPeriodo({ attempts: 3 });
  let volte = 0;
  deps.api.markFailed = async () => { volte += 1; if (volte === 1) throw new Error('HTTP 502'); return {}; };
  const out = await grindSession(GRIND, deps);
  assert.equal(volte, 2);
  assert.equal(out.stopped_reason.kind, 'period_not_applied');
  assert.doesNotMatch(out.stopped_reason.detail, /rimasta in corso/);
});

test('la piattaforma non risponde mai: il fermo dice che la run e\' rimasta in corso', async () => {
  for (const attempts of [0, 3]) {
    const { deps } = guastoPeriodo({ attempts });
    let volte = 0;
    const giu = async () => { volte += 1; throw new Error('HTTP 502'); };
    deps.api.reclaimRun = giu;
    deps.api.markFailed = giu;
    const out = await grindSession(GRIND, deps);
    assert.equal(volte, 2, 'due chiamate e basta');
    assert.equal(out.stopped_reason.kind, 'period_not_applied');
    assert.match(out.stopped_reason.detail, /La run 1 e' rimasta in corso/);
  }
});

test('anomalia e piattaforma che non risponde: stesso avviso', async () => {
  const { deps } = makeDeps({ runs: [{ id: 1, symbol: 'EURUSD', timeframe: '15', input_set: { in_0: 7 } }], metricsSeq: [M()] });
  deps.readInputValues = async () => ({ in_0: 1, in_40: 10000 });
  deps.api.markFailed = async () => { throw new Error('HTTP 502'); };
  const out = await grindSession(GRIND, deps);
  assert.equal(out.stopped_reason.kind, 'readback_mismatch');
  assert.match(out.stopped_reason.detail, /La run 1 e' rimasta in corso/);
});

test('stale_metrics torna in coda, readback_mismatch no: e\' la configurazione', async () => {
  const run = { id: 1, symbol: 'EURUSD', timeframe: '5', input_set: { in_0: 7 }, period_start: '2024-08-11', period_end: '2026-08-11' };
  for (const [atteso, extra] of [['stale_metrics', {}], ['readback_mismatch', { readInputValues: async () => ({ in_0: 1, in_40: 10000 }) }]]) {
    const { deps } = makeDeps({ runs: [run], metricsSeq: [M()], metricheFerme: true });
    const chiamate = [];
    deps.api.markFailed = async () => { chiamate.push('failed'); return {}; };
    deps.api.reclaimRun = async () => { chiamate.push('coda'); return {}; };
    deps.reportObsoleto = async () => atteso === 'stale_metrics';
    deps.attendiReportAggiornato = async () => ({ aggiornato: atteso !== 'stale_metrics', click: 1 });
    Object.assign(deps, extra);
    const out = await grindSession(GRIND, deps);
    assert.equal(out.stopped_reason?.kind, atteso);
    assert.deepEqual(chiamate, [atteso === 'stale_metrics' ? 'coda' : 'failed']);
  }
});

// ── Una caduta a meta' misura non consuma la run ─────────────────────────────────────────────────

/** Una run con lo stato vero sulla piattaforma finta: `finalize` crea un backtest ogni volta che riesce. */
function bancoCaduta() {
  const banco = makeDeps({ runs: [{ id: 1, symbol: 'EURUSD', timeframe: '15', input_set: { in_0: 42 } }], metricsSeq: [M(), M({ net_profit: 300 })] });
  const v = { status: 'pending', backtest: 0, errore: null };
  Object.assign(banco.deps.api, {
    markRunning: async () => { v.status = 'running'; },
    markFailed: async (_id, e) => { v.status = 'failed'; v.errore = e; return {}; },
    reclaimRun: async (_id, e) => { v.status = 'pending'; v.errore = e; return {}; },
    getRun: async () => ({ id: 1, status: v.status }),
    finalize: async () => { v.status = 'done'; v.backtest += 1; return {}; },
  });
  return { ...banco, v };
}

test('TradingView cade dopo markRunning, in piu\' modi: la run torna in coda', async () => {
  for (const m of ['WebSocket connection closed', 'CDP connection failed after 5 attempts: ECONNREFUSED', 'Inspected target navigated or closed', 'No TradingView chart target found. Is TradingView open with a chart?', 'Cannot find context with specified id']) {
    const { deps, v } = bancoCaduta();
    deps.setInputs = async () => { throw new Error(m); };
    const out = await grindSession(GRIND, deps);
    assert.deepEqual([v.status, out.stopped_reason.kind, out.failed], ['pending', 'tradingview_unreachable', 0], m);
    assert.match(v.errore, /^tradingview_unreachable: /);
  }
  // Un errore vero nella pagina resta com'era, anche se nomina un WebSocket.
  const { deps, v } = bancoCaduta();
  deps.setInputs = async () => { throw new Error('JS evaluation error: TypeError: WebSocket is undefined'); };
  assert.equal((await grindSession(GRIND, deps)).stopped_reason.kind, 'runtime_error');
  assert.equal(v.status, 'failed');
});

test('scatto non riuscito: la run torna in coda e il grind si ferma', async () => {
  const { deps, v } = bancoCaduta();
  deps.captureScreenshot = async () => ({ file_path: null });
  const out = await grindSession(GRIND, deps);
  assert.deepEqual([v.status, v.backtest, out.stopped_reason.kind], ['pending', 0, 'tradingview_unreachable']);
});

test('finalize riuscito ma risposta persa: la run e\' fatta, un backtest solo', async () => {
  const { deps, v } = bancoCaduta();
  const { finalize } = deps.api;
  deps.api.finalize = async () => { await finalize(); throw new Error('POST /api/v1/backtest-runs/1/finalize → The operation was aborted due to timeout'); };
  const out = await grindSession(GRIND, deps);
  assert.deepEqual([v.status, v.backtest, out.executed, out.failed, out.stopped_reason, out.rows[0].status], ['done', 1, 1, 0, null, 'done']);
});

test('finalize ancora in scrittura quando si rilegge: si aspetta, niente ritorno in coda', async () => {
  const { deps, v } = bancoCaduta();
  let letture = 0;
  deps.api.finalize = async () => { throw new Error('POST /x → fetch failed'); };
  deps.api.getRun = async () => { letture += 1; if (letture === 2) { v.status = 'done'; v.backtest = 1; } return { id: 1, status: v.status }; };
  const out = await grindSession(GRIND, deps);
  assert.deepEqual([v.status, out.executed], ['done', 1]);
});

test('salvataggio non riuscito per la rete: in coda; stato non rileggibile: la run non si tocca', async () => {
  for (const nome of ['stageEquity', 'finalize']) {
    const { deps, v } = bancoCaduta();
    deps.api[nome] = async () => { throw new Error('POST /x → HTTP 502: <html>corpo</html>'); };
    const out = await grindSession(GRIND, deps);
    assert.deepEqual([v.status, v.backtest, out.stopped_reason.kind], ['pending', 0, 'platform_unreachable'], nome);
    assert.doesNotMatch(v.errore + JSON.stringify(out), /html/);
  }
  const { deps, v } = bancoCaduta();
  const giu = async () => { throw new Error('POST /x → fetch failed'); };
  Object.assign(deps.api, { finalize: giu, getRun: giu, reclaimRun: giu, markFailed: giu });
  const out = await grindSession(GRIND, deps);
  assert.equal(v.status, 'running');
  assert.match(out.stopped_reason.detail, /rimasta in corso/);
});

test('stesso ticker su un\'altra borsa dichiarata: il grafico passa a quella della run, o ci si ferma', async () => {
  const banco = (symbol) => {
    const b = makeDeps({ runs: [{ id: 1, symbol: 'OANDA:EURUSD', timeframe: '15', input_set: { in_0: 42 } }], metricsSeq: [M(), M({ net_profit: 200 }), M({ net_profit: 300 })] });
    b.chart.symbol = symbol;
    b.chiesti = [];
    const { setSymbol } = b.deps;
    b.deps.setSymbol = async (a) => { b.chiesti.push(a.symbol); return setSymbol(a); };
    return b;
  };
  const altra = banco('FX:EURUSD');
  const out = await grindSession(GRIND, altra.deps);
  assert.deepEqual([out.executed, altra.chart.symbol], [1, 'OANDA:EURUSD']);

  const ferma = banco('FX:EURUSD');
  ferma.deps.setSymbol = async () => {};
  const r = await grindSession(GRIND, ferma.deps);
  assert.deepEqual([r.stopped_reason.kind, ferma.finalized.length], ['symbol_not_applied', 0]);

  const nuda = banco('EURUSD');
  assert.equal((await grindSession(GRIND, nuda.deps)).executed, 1);
  assert.deepEqual(nuda.chiesti, [], 'senza borsa vale come prima');
});

// ── La pagina di TradingView ricaricata a meta' misura ───────────────────────────────────────────

const CADUTA = { kind: 'tradingview_unreachable', detail: 'pagina caduta' };
const SESSIONE = { kind: 'session_disconnected', detail: 'account in uso altrove' };
const RICARICATA = "JS evaluation error: TypeError: Cannot read properties of undefined (reading '_activeChartWidgetWV')\n    at <anonymous>:3:40";

test('pagina ricaricata dopo markRunning: in coda, sia riconosciuta dal messaggio sia dalla pagina', async () => {
  for (const [messaggio, pronta] of [[RICARICATA, true], ["JS evaluation error: TypeError: Cannot read properties of null (reading 'getStudyById')", false]]) {
    const { deps, v } = bancoCaduta();
    deps.setInputs = async () => { throw new Error(messaggio); };
    deps.guastoPagina = async () => (pronta ? null : CADUTA);
    const out = await grindSession(GRIND, deps);
    assert.deepEqual([v.status, out.stopped_reason.kind, out.failed], ['pending', 'tradingview_unreachable', 0], messaggio);
  }
  const { deps, v } = bancoCaduta();
  deps.setInputs = async () => { throw new Error('JS evaluation error: TypeError: window.TradingViewApi.x is not a function'); };
  deps.guastoPagina = async () => null;
  assert.equal((await grindSession(GRIND, deps)).stopped_reason.kind, 'runtime_error');
  assert.equal(v.status, 'failed');
});

test('caduta ingoiata dalle letture: niente run consumata, qualunque anomalia ne esca', async () => {
  const casi = {
    'report illeggibile': (d) => { d.readReportFor = async () => ({ success: false, metrics: {}, error: 'x' }); d.readPanelMetrics = async () => null; },
    'valori spariti': (d) => { d.readInputValues = async () => ({}); },
    'input non applicati': (d) => { d.setInputs = async () => ({ updated_inputs: {}, missing: ['in_0'] }); },
  };
  for (const [nome, rompi] of Object.entries(casi)) {
    const { deps, v } = bancoCaduta();
    rompi(deps);
    deps.guastoPagina = async () => CADUTA;
    const out = await grindSession({ ...GRIND, recalc_timeout_ms: 50, recalc_stable_checks: 1 }, deps);
    assert.deepEqual([v.status, out.stopped_reason.kind], ['pending', 'tradingview_unreachable'], nome);
    // A pagina viva il motivo e la classe restano i loro.
    const vivo = bancoCaduta();
    rompi(vivo.deps);
    vivo.deps.guastoPagina = async () => null;
    const o = await grindSession({ ...GRIND, recalc_timeout_ms: 50, recalc_stable_checks: 1 }, vivo.deps);
    const atteso = { 'report illeggibile': ['pending', 'panel_unreadable'], 'valori spariti': ['failed', 'readback_mismatch'], 'input non applicati': ['failed', 'inputs_not_applied'] }[nome];
    assert.deepEqual([vivo.v.status, o.stopped_reason.kind], atteso, nome);
  }
});

test('pannello illeggibile con lo studio in errore: e\' lo studio, non l\'ambiente', async () => {
  const { deps, v } = bancoCaduta();
  let rotto = false;
  const { setInputs } = deps;
  deps.setInputs = async (a) => { rotto = true; return setInputs(a); };
  deps.readStudyStatus = async () => (rotto ? { ok: false, type: 3, error: 'Division by zero' } : { ok: true, type: 0, error: null });
  deps.readReportFor = async () => ({ success: false, metrics: {}, error: 'report non ancora calcolato' });
  deps.readPanelMetrics = async () => null;
  const out = await grindSession({ ...GRIND, recalc_timeout_ms: 50, recalc_stable_checks: 1 }, deps);
  assert.deepEqual([v.status, out.stopped_reason.kind], ['failed', 'study_runtime_error']);
  assert.match(v.errore, /Division by zero/);
});

test('pannello senza numeri di partenza: torna in coda, e al tetto si chiude', async () => {
  for (const [attempts, atteso] of [[1, 'pending'], [3, 'failed']]) {
    const { deps, v } = bancoCaduta();
    const { nextRun } = deps.api;
    deps.api.nextRun = async () => { const x = await nextRun(); return x && { ...x, attempts }; };
    let scritto = false;
    const { setInputs } = deps;
    deps.setInputs = async (a) => { scritto = true; return setInputs(a); };
    deps.readReportFor = async () => (scritto ? { success: true, metrics: M() } : { success: true, metrics: {} });
    deps.readPanelMetrics = async () => null;
    const out = await grindSession({ ...GRIND, recalc_timeout_ms: 50, recalc_stable_checks: 1 }, deps);
    assert.deepEqual([v.status, out.stopped_reason.kind], [atteso, 'baseline_unavailable']);
  }
});

test('feed ritardato della stessa borsa: e\' lo stesso mercato', async () => {
  const { deps, chart, finalized } = makeDeps({ runs: [{ id: 1, symbol: 'EUREX:FDXS1!', timeframe: '15', input_set: { in_0: 42 } }], metricsSeq: [M(), M({ net_profit: 200 }), M({ net_profit: 300 })] });
  chart.symbol = 'FX:EURUSD';
  deps.setSymbol = async () => { chart.symbol = 'EUREX_DLY:FDXS1!'; };
  const out = await grindSession(GRIND, deps);
  assert.deepEqual([out.executed, out.stopped_reason], [1, null]);
  assert.equal(finalized[0].payload.symbol, 'EUREX:FDXS1!');
});

test('stessoMercato: _DLY non conta, da nessuna parte; un\'altra borsa si', () => {
  for (const [a, b, atteso] of [
    ['EUREX:FDXS1!', 'EUREX_DLY:FDXS1!', true], ['eurex_dly:FDXS1!', 'EUREX:FDXS1!', true], ['EUREX_DLY:FDXS1!', 'FDXS1!', true],
    ['EUREX_DLY:FDXS1!', 'EUREX_DLY:FDXS1!', true], ['FX:EURUSD', 'OANDA:EURUSD', false], ['FX_DLY:EURUSD', 'OANDA:EURUSD', false],
    ['CME_MINI_DL:ES1!', 'CME_MINI:ES1!', true], ['CME_MINI_DL:ES1!', 'CME_MINI_DLY:ES1!', true], ['CME_MINI_DL:ES1!', 'CBOT_MINI:ES1!', false],
    ['EUREX_DLY:FDXS1!', 'EUREX:FDXM1!', false], ['X:A_DLY', 'X:A', false],
  ]) assert.equal(stessoMercato(a, b), atteso, `${a} ${b}`);
});

// ── Account in uso su un altro dispositivo ───────────────────────────────────────────────────────

const TESTO_SESSIONE = 'Sessione disconnessaLa sessione è terminata perché l\'account è stato richiamato da un altro browser o dispositivo.ChiusuraConnetti';

test('guastoPagina: la finestra della sessione, non un\'offerta; il grafico che manca; mai per un dubbio', async () => {
  const conGrafico = { TradingViewApi: { _activeChartWidgetWV: { value: () => ({}) } } };
  const leggi = async (dialoghi, window = conGrafico) => {
    const premuti = [];
    const nodi = dialoghi.map(([textContent, visibile]) => ({
      textContent, getClientRects: () => (visibile ? [{}] : []), querySelectorAll: () => { premuti.push('bottoni'); return []; }, click: () => premuti.push('click'),
    }));
    const document = { querySelectorAll: (q) => { assert.equal(q, '[data-dialog-name="gopro"]'); return nodi; } };
    const g = await guastoPagina({ evaluate: async (e) => vm.runInNewContext(e, { window, document }) });
    assert.deepEqual(premuti, [], 'si legge soltanto');
    return g?.kind ?? null;
  };
  assert.equal(await leggi([[TESTO_SESSIONE, true]]), 'session_disconnected');
  assert.equal(await leggi([['Session disconnected. Your session ended because…', true]]), 'session_disconnected');
  assert.equal(await leggi([[TESTO_SESSIONE, false]]), null, 'nascosta');
  assert.equal(await leggi([['Passa a Premium: più indicatori, più dispositivi in una sessione', true]]), null, 'offerta');
  assert.equal(await leggi([]), null);
  assert.equal(await leggi([], {}), 'tradingview_unreachable');
  assert.equal(await leggi([], { TradingViewApi: { _activeChartWidgetWV: { value: () => null } } }), 'tradingview_unreachable');
  assert.equal(await leggi([[TESTO_SESSIONE, true]], {}), 'session_disconnected', 'la sessione spiega di piu\'');
  const lancia = (m) => guastoPagina({ evaluate: async () => { throw new Error(m); } });
  assert.equal((await lancia('CDP connection failed')).kind, 'tradingview_unreachable');
  assert.equal(await lancia('altro'), null);
});

test('causaVera: la sessione sostituisce ogni motivo, la pagina caduta solo quelli che non sono gia\' ambiente', async () => {
  const con = (g) => async (kind) => (await causaVera({ kind, detail: 'd' }, async () => g)).kind;
  assert.equal(await con(SESSIONE)('report_not_synced'), 'session_disconnected');
  assert.equal(await con(SESSIONE)('version_mismatch'), 'session_disconnected');
  assert.equal(await con(CADUTA)('report_not_synced'), 'report_not_synced');
  assert.equal(await con(CADUTA)('version_mismatch'), 'tradingview_unreachable');
  assert.equal(await con(CADUTA)('version_not_loaded'), 'tradingview_unreachable');
  assert.equal(await con(null)('version_mismatch'), 'version_mismatch');
  assert.equal((await causaVera({ kind: 'x', detail: 'd' }, async () => { throw new Error('y'); })).kind, 'x');
});

test('sessione presa da un altro dispositivo a meta\' run: in coda col motivo vero, qualunque cosa si veda', async () => {
  const casi = {
    contesto: (d) => { d.setTimeframe = async () => {}; d.getChartState = async () => ({ symbol: 'EURUSD', resolution: '60' }); },
    'pannello illeggibile': (d) => { d.readReportFor = async () => ({ success: false, metrics: {} }); d.readPanelMetrics = async () => null; },
    'zero trade': (d) => { d.readReportFor = async () => ({ success: true, metrics: { total_trades: 0 } }); d.readPanelMetrics = async () => ({ success: true, metrics: { total_trades: 0 } }); },
    'input non applicati': (d) => { d.setInputs = async ({ inputs }) => ({ updated_inputs: inputs, missing: [] }); },
    scatto: (d) => { d.captureScreenshot = async () => ({ file_path: null }); },
    eccezione: (d) => { d.setInputs = async () => { throw new Error('boh'); }; },
  };
  for (const [nome, rompi] of Object.entries(casi)) {
    const { deps, v } = bancoCaduta();
    rompi(deps);
    deps.guastoPagina = async () => SESSIONE;
    const out = await grindSession(GRIND, deps);
    assert.deepEqual([v.status, out.stopped_reason?.kind, out.failed, v.backtest], ['pending', 'session_disconnected', 0, 0], nome);
    assert.match(v.errore, /^session_disconnected: /);
  }
});

test('sessione presa da un altro dispositivo: la versione che non si carica dice il motivo vero', async () => {
  const { deps, v } = bancoCaduta();
  const { nextRun } = deps.api;
  deps.api.nextRun = async () => { const x = await nextRun(); return x && { ...x, expected_version: { id: 16, version_number: '1.6.0', load: true } }; };
  deps.verificaVersione = async () => ({ ok: false, script_id: 'USER;a', tv_version: '3.0' });
  deps.caricaVersione = async () => ({ ok: false, motivo: 'nessuna risposta in tempo' });
  deps.guastoPagina = async () => SESSIONE;
  const out = await grindSession(GRIND, deps);
  assert.deepEqual([v.status, out.stopped_reason.kind], ['pending', 'session_disconnected']);
  assert.doesNotMatch(out.stopped_reason.detail, /script nuovo/);
});

test('versione che non si carica per un guasto di passaggio: la run resta in coda, il fermo e\' di ambiente', async () => {
  for (const [esito, kind] of [[{ motivo: 'nessuna risposta in tempo' }, 'version_not_loaded'], [{ motivo: 'HTTP 503', guasto: 'platform_unreachable' }, 'platform_unreachable'], [{ motivo: 'nessuna', assente: true }, 'version_mismatch']]) {
    const { deps, v } = bancoCaduta();
    const { nextRun } = deps.api;
    deps.api.nextRun = async () => { const x = await nextRun(); return x && { ...x, expected_version: { id: 16, version_number: '1.6.0', load: true } }; };
    deps.verificaVersione = async () => ({ ok: false, script_id: 'USER;a', tv_version: '3.0' });
    deps.caricaVersione = async () => ({ ok: false, ...esito });
    const out = await grindSession(GRIND, deps);
    assert.deepEqual([v.status, out.failed, out.stopped_reason.kind], ['pending', 0, kind]);
    assert.equal(/Se si ripete: /.test(out.stopped_reason.detail), kind !== 'version_mismatch');
    assert.ok(out.stopped_reason.detail.includes(esito.motivo));
  }
});

test('misura riuscita ma pagina guasta: non si salva, la run torna in coda; a pagina sana una lettura sola', async () => {
  for (const guasto of [SESSIONE, CADUTA]) {
    const { deps, v } = bancoCaduta();
    let equity = 0;
    deps.api.stageEquity = async () => { equity += 1; };
    deps.guastoPagina = async () => guasto;
    const out = await grindSession(GRIND, deps);
    assert.deepEqual([v.status, v.backtest, equity, out.executed, out.stopped_reason?.kind], ['pending', 0, 0, 0, guasto.kind]);
  }
  const { deps, v } = bancoCaduta();
  let letture = 0;
  deps.guastoPagina = async () => { letture += 1; return null; };
  assert.equal((await grindSession(GRIND, deps)).executed, 1);
  assert.deepEqual([v.backtest, letture], [1, 1]);
});

test('finalize arrivato in fondo dopo la prima rilettura: la run e\' riuscita, non rimasta in corso', async () => {
  const { deps, v } = bancoCaduta();
  let letture = 0;
  deps.api.finalize = async () => { throw new Error('POST /x → fetch failed'); };
  deps.api.getRun = async () => { letture += 1; if (letture > 3) v.status = 'done'; return { id: 1, status: v.status }; };
  const out = await grindSession(GRIND, deps);
  assert.deepEqual([v.status, out.executed, out.failed, out.stopped_reason, out.rows.map((r) => [r.status, r.trades])], ['done', 1, 0, null, [['done', M().total_trades]]]);
});
