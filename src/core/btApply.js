/**
 * Replica un backtest della piattaforma sul chart TradingView: symbol, timeframe, periodo di
 * test, input di logica e Proprieta'. Ogni passo si rilegge; nessuna decisione dentro.
 *
 * E' il motore del comando «Imposta input su TV». Fino al 2026-09-03 era un handler manuale
 * eseguito dal modello turno per turno; qui e' codice, e quando qualcosa non torna si ferma con
 * un codice d'errore invece di provare altro.
 *
 * La difesa dal pannello in ritardo e' la stessa del grind (backtest.js, `corsaColRidisegno`):
 * si fotografa una baseline DOPO il contesto e PRIMA del set, si attende il ricalcolo contro
 * quella firma, e se i numeri sono identici pur avendo chiesto un cambiamento si rilegge invece
 * di fidarsi. Identita' con banner sparito anche dopo le riletture = legittima (C4); identita'
 * con banner ancora su = report mai ricalcolato, `stale_metrics`.
 */
import { preparaPerDefault, erroreDiPreparazione } from './btPronto.js';
import { setInputs as realSetInputs } from './indicators.js';
import { setSymbol as realSetSymbol, setTimeframe as realSetTimeframe, getState as realGetState } from './chart.js';
import { setCustomPeriod as realSetCustomPeriod, readTestPeriod as realReadTestPeriod } from './btPeriod.js';
import {
  readPanelMetrics as realReadPanelMetrics, ensureTesterPanel as realEnsureTesterPanel,
  attendiReportAggiornato as realAttendiReport, aggiornaReportSeObsoleto as realAggiornaReportSeObsoleto,
  reportObsoleto as realReportObsoleto,
} from './btPanel.js';
import {
  readDeepState as realReadDeepState, sincronizzaReport, riferimentoRichiesta, segnoPerDefault, versioneDaProvare,
} from './btDeep.js';
import {
  readInputsInfo as realReadInputsInfo, readInputValues as realReadInputValues,
  readReportFor as realReadReportFor, readStrategyLoading as realReadStrategyLoading,
  readStudyStatus as realReadStudyStatus, ensureVisibleFor as realEnsureVisibleFor,
} from './btChart.js';
import {
  waitForRecalc, applicaContestoRun, leggiMetricheEffettive, giornoISO, rileggiFinoACambio, fpNotoO,
} from './backtest.js';
import { resolveStrategyEntity, resolveInputKeys } from './btCost.js';
import { fingerprint } from './btMetrics.js';
import { rimedioRifiutoTv, sincronizzaDopoVersione, spiegaReportMancante } from './btDeep.js';
import { guastoPagina as realGuastoPagina } from './btPagina.js';
import { portaVersione, verificaVersione as realVerificaVersione, caricaVersione as realCaricaVersione } from './btVersione.js';

const realSleep = (ms) => new Promise((r) => setTimeout(r, ms));

const rifiuto = (kind, detail, extra = {}) => ({ ok: false, error: { kind, detail }, ...extra });

const INPUT_ILLEGGIBILI = "TradingView non riesce piu' a leggere gli input della strategia: lo studio e' compromesso "
  + "(di solito da un valore di tipo sbagliato, es. un colore scritto come numero) e i suoi numeri non valgono. "
  + 'Rimuovi la strategia dal chart e rimettila, poi rilancia.';

/**
 * Cosa scrivere sulla strategia viva. Preferisce l'archivio per id (`applied_inputs`, dal
 * 2026-08-24), altrimenti il dizionario per nome + le Proprieta' da `extra_metrics.properties`.
 * Un input di logica irrisolto = versione diversa (si ferma). Una Proprieta' irrisolta si salta
 * con avviso: dipende dalla versione di TradingView, non della strategia.
 */
function inputsDaReplicare(bt, info) {
  const archivio = bt.applied_inputs && typeof bt.applied_inputs === 'object' && Object.keys(bt.applied_inputs).length ? bt.applied_inputs : null;
  if (archivio) {
    const logica = {};
    const proprieta = {};
    for (const [id, e] of Object.entries(archivio)) {
      if (e && e.block === 'property') proprieta[id] = e; else logica[id] = e;
    }
    const rl = resolveInputKeys(info, logica);
    const rp = resolveInputKeys(info, proprieta);
    return {
      colors_skipped: [...rl.skippedColor, ...rp.skippedColor].map((id) => archivio[id]?.name || id),
      resolved: { ...rl.resolved, ...rp.resolved },
      unresolved: rl.unresolved,
      // Input di logica nuovi sulla strategia viva: versione diversa (solo dal blocco logica).
      extraLogic: rl.extraLogic,
      // Per nome, come nel ramo per nome: un id `in_K` orfano non dice niente a chi legge.
      properties_skipped: rp.unresolved.map((id) => archivio[id]?.name || id),
      inputs: Object.keys(rl.resolved).length,
      properties: Object.keys(rp.resolved).length,
    };
  }
  const logica = resolveInputKeys(info, bt.inputs || {});
  const props = resolveInputKeys(info, bt.extra_metrics?.properties || {});
  return {
    colors_skipped: [...logica.skippedColor, ...props.skippedColor],
    resolved: { ...logica.resolved, ...props.resolved },
    unresolved: logica.unresolved,
    extraLogic: [],
    properties_skipped: props.unresolved,
    null_skipped: [...logica.skippedNull, ...props.skippedNull],
    inputs: Object.keys(logica.resolved).length,
    properties: Object.keys(props.resolved).length,
  };
}

/**
 * Confronto tollerante fra richiesto e riletto: `"60"` e `60` sono lo stesso valore (TV rilegge
 * le resolution come stringa), ma `""` NON e' `0` e `true` NON e' `1` — `Number('')` e
 * `Number(true)` mentirebbero, e un input vuoto passerebbe per applicato.
 */
export function stessoValore(expected, got) {
  if (expected == null || got == null) return expected == got;
  if (got === expected) return true;
  if (typeof expected === 'boolean' || typeof got === 'boolean') return false;
  const vuota = (v) => typeof v === 'string' && v.trim() === '';
  if (vuota(expected) || vuota(got)) return false;
  const a = Number(expected);
  const b = Number(got);
  return Number.isFinite(a) && Number.isFinite(b) && a === b;
}

/**
 * Il messaggio d'errore di runtime dello studio, o null se sta bene. Guardia, non oracolo: se lo
 * stato non e' leggibile si prosegue invece di inventarsi un guasto.
 */
async function statoStudio(entityId, readStudyStatus) {
  try {
    const st = await readStudyStatus(entityId);
    return st && st.ok === false ? (st.error || 'errore di runtime') : null;
  } catch {
    return null;
  }
}

export async function applyBacktest(opts, deps = {}) {
  const { backtest_id, command_id = null, recalc_timeout_ms = 45000 } = opts;
  const {
    api,
    getChartState = realGetState, readInputsInfo = realReadInputsInfo, readInputValues = realReadInputValues,
    setInputs = realSetInputs, setSymbol = realSetSymbol, setTimeframe = realSetTimeframe,
    setCustomPeriod = realSetCustomPeriod, readTestPeriod = realReadTestPeriod, ensureTesterPanel = realEnsureTesterPanel,
    preparaTradingView = preparaPerDefault(ensureTesterPanel),
    attendiReportAggiornato = realAttendiReport, aggiornaReportSeObsoleto = realAggiornaReportSeObsoleto,
    readStrategyLoading = realReadStrategyLoading,
    readReportFor = realReadReportFor, readPanelMetrics = realReadPanelMetrics,
    readStudyStatus = realReadStudyStatus, ensureVisibleFor = realEnsureVisibleFor, sleep = realSleep,
    readDeepState = realReadDeepState, reportObsoleto = realReportObsoleto, now = () => performance.now(),
    segnoReport = segnoPerDefault(readDeepState),
    verificaVersione = realVerificaVersione, caricaVersione = realCaricaVersione, guastoPagina = realGuastoPagina,
  } = deps;
  if (!backtest_id) throw new Error('backtest_id è obbligatorio');
  if (!api || typeof api.getBacktest !== 'function') throw new Error('deps.api.getBacktest è obbligatorio');
  const nota = async (m) => { if (typeof api.progress === 'function') await api.progress(command_id, m); };
  // Cosa e' successo alla versione sul grafico: va in ogni risposta, anche in un rifiuto successivo.
  let sullaVersione = {};
  const fail = async (kind, detail, extra = {}) => {
    // Con l'account in uso altrove ogni passo fallisce a modo suo: il motivo vero e' uno solo.
    const g = await guastoPagina().catch(() => null);
    const vera = g?.kind === 'session_disconnected' ? g : { kind, detail };
    return rifiuto(vera.kind, vera.detail, { ...extra, ...sullaVersione });
  };

  // Il report si aspetta sulla RICHIESTA di backtest esteso, non sul banner ne' sui numeri: vedi
  // btDeep.js. Dove il modello di TradingView non e' leggibile (`disponibile: false`) restano le
  // attese di prima, invariate.
  const sincronizza = (extra = {}) => sincronizzaReport({
    readDeepState, reportObsoleto,
    cliccaAggiorna: () => aggiornaReportSeObsoleto({ tentativi: 1, attesaMs: 0 }),
    sleep, now, timeoutMs: Math.max(recalc_timeout_ms, 60000), ...extra,
  });
  // Il requestId di ADESSO, letto PRIMA di cambiare contesto o input: e' il riferimento che la
  // richiesta buona deve superare (`richiestaDopo`). null = modello non leggibile: non si sincronizza.
  const richiestaCorrente = () => riferimentoRichiesta({ readDeepState, sleep, now, timeoutMs: Math.max(recalc_timeout_ms, 60000) });
  const NON_SINCRONIZZABILE = { disponibile: false };
  const reportNonArrivato = (sinc) => (sinc.motivo === 'errore_tradingview'
    ? ['deep_backtest_error', `TradingView ha rifiutato il backtest esteso ("${sinc.errore}"): il report non esiste, quindi le metriche non sono leggibili. ${rimedioRifiutoTv(sinc.errore)} e rilancia.`]
    : ['report_not_synced', `${spiegaReportMancante(sinc.motivo).cosa}: le metriche sul pannello sono di una configurazione precedente. ${spiegaReportMancante(sinc.motivo).rimedio}, poi rilancia.`]);

  const bt = await api.getBacktest(backtest_id);
  if (!bt) return rifiuto('backtest_not_found', `backtest #${backtest_id} non trovato`);

  const ris = resolveStrategyEntity(await getChartState(), bt.strategy_name);
  // Una strategia in errore puo' essere solo la versione sbagliata: se quella giusta si conosce, prima
  // si prova a metterla. Se non si sostituisce, il fermo e' quello di sempre.
  const inErrore = ris.error?.kind === 'strategy_in_error' ? ris.error : null;
  if (ris.error && !(inErrore && bt.project_version?.id)) return fail(ris.error.kind, ris.error.detail);
  let entity_id = ris.entity_id;

  // ⛔ PRIMA DI TUTTO, LA VERSIONE ⛔
  // Replicare la 1.6.0 su un grafico con la 1.7.0 ha corrotto la strategia (#1855, 21/12/2026). Si
  // confronta il codice e, se e' un altro, si mette la versione salvata giusta: da qui in poi vale il
  // SUO id. Codice non leggibile o piattaforma senza `project_version`: restano i controlli sotto.
  let richiestaPrimaDellaVersione; // definita solo se c'e' una versione caricata da provare; null = non leggibile
  if (bt.project_version?.id) {
    // Il riferimento sta nel pannello del tester: chiuso, non si leggerebbe, e dopo il carico non ci
    // sarebbe modo di pretendere un report nuovo. Se non si apre lo dice il controllo piu' sotto.
    let primo = null;
    try { primo = await preparaTradingView(); } catch { /* idem */ }
    if (primo?.error?.kind === 'session_disconnected') return fail(primo.error.kind, primo.error.detail);
    const richiesta = await richiestaCorrente();
    const v = await portaVersione(
      { entity_id, versione: bt.project_version, soggetto: 'Il backtest è', riferimento: richiesta },
      { api, nota, verificaVersione, caricaVersione },
    );
    if (v.errore) return fail(v.guasto ?? 'version_mismatch', v.errore);
    entity_id = v.entity_id;
    sullaVersione = { ...(v.caricata && { version_loaded: v.caricata }), ...(v.avviso && { version_warning: v.avviso }) };
    if (v.caricata) richiestaPrimaDellaVersione = richiesta;
    else if (inErrore) return fail(inErrore.kind, inErrore.detail);
  }

  const info = await readInputsInfo(entity_id);
  if (!Array.isArray(info) || !info.length) return fail('strategy_not_on_chart', `nessun input leggibile per ${entity_id}`);

  const piano = inputsDaReplicare(bt, info);
  if (piano.unresolved.length) {
    return fail('version_mismatch', `input del backtest assenti sulla strategia viva: ${piano.unresolved.join(', ')} — versione diversa?`);
  }
  // ⛔ LA STRATEGIA VIVA HA INPUT CHE IL BACKTEST NON CONOSCE ⛔
  // E' la versione piu' nuova: scrivere gli input archiviati non riprodurrebbe quel backtest e le
  // Proprieta' scivolerebbero. Ci si ferma PRIMA di ogni tocco al grafico (anche ensureVisibleFor).
  if (piano.extraLogic.length) {
    return fail('version_mismatch', `la strategia sul grafico ha input che il backtest non ha: ${piano.extraLogic.join(', ')} — e' una versione piu' nuova. Rimetti sul grafico la versione del backtest e rilancia.`);
  }

  // ⛔ INPUT ILLEGGIBILI = STRATEGIA GIA' ROTTA ⛔
  // getInputsInfo() elenca gli input anche quando TradingView non riesce piu' a prepararne i
  // valori; getInputValues() allora torna vuoto e ogni rilettura darebbe `null`. Non e' "input non
  // applicati": e' uno studio compromesso (sul #1306 da un colore scritto come numero), e scriverci
  // sopra non lo ripara. Ci si ferma prima di toccare il chart.
  if (!Object.keys(await readInputValues(entity_id)).length) {
    return fail('inputs_unreadable', INPUT_ILLEGGIBILI);
  }

  // ⛔ UNA STRATEGIA NASCOSTA NON HA REPORT ⛔
  // TradingView non calcola il report di una strategia invisibile: il pannello mostra «Aggiungi
  // la strategia a questo grafico», il pulsante del periodo non c'e' e le metriche sono vuote. Il
  // grind la accende da sempre (ensureVisibleFor); qui mancava, ed e' stato scambiato per un
  // pannello chiuso (2026-09-21, #1306). Resta accesa: il chart ora mostra quel backtest.
  const vis = await ensureVisibleFor(entity_id);
  if (vis && vis.visible === false) {
    return fail('strategy_hidden', `la strategia "${bt.strategy_name}" e' nascosta sul chart e non si riesce a renderla visibile: accendila (icona dell'occhio) e rilancia.`);
  }
  if (vis?.wasHidden) await nota('strategia nascosta sul chart → resa visibile (senza, TradingView non calcola il report)');

  // Da qui in poi il chart viene toccato: ogni fallimento riporta cosa e' gia' stato applicato.
  let periodo = null;
  let inputsSet = false;
  const appliedSoFar = () => ({
    applied_so_far: { symbol: bt.symbol, timeframe: String(bt.timeframe), period: periodo?.label ?? null, inputs_set: inputsSet },
  });

  await nota(`Imposto sul chart il backtest #${bt.id}: ${bt.symbol} ${bt.timeframe}, ${piano.inputs} input + ${piano.properties} Proprietà`);

  // Il pannello Strategy Tester si apre SEMPRE, non solo quando cambia il contesto.
  // Il pulsante del periodo di test vive li' dentro, e con periodo ristretto il pannello e' anche
  // l'unica fonte valida di metriche (l'API interna e' cieca al periodo). `applicaContestoRun` lo
  // apre solo dopo un cambio di symbol/timeframe: se il backtest e' gia' sul contesto del chart —
  // il caso piu' comune, e quello del #1009 il 2026-09-04 — non lo apriva nessuno e il periodo
  // falliva con "pulsante non presente". Il grind lo fa da sempre a inizio giro; qui mancava.
  const pronto = await preparaTradingView();
  if (!pronto.ok) {
    if (['window_hidden', 'session_disconnected'].includes(pronto.error.kind)) return fail(pronto.error.kind, pronto.error.detail);
    return fail('panel_not_open', `${pronto.error.detail}. Aprilo su TradingView (Strategy Tester, in basso) e rilancia: senza quel pannello il periodo di test non e' impostabile ne' leggibile.`);
  }
  if (pronto.nota) await nota(pronto.nota);

  // Caricata da una chiamata precedente che si e' fermata prima del report: vale come caricata adesso.
  if (richiestaPrimaDellaVersione === undefined) {
    richiestaPrimaDellaVersione = await versioneDaProvare({ entity_id, segno: segnoReport, readDeepState, sleep, now, timeoutMs: Math.max(recalc_timeout_ms, 60000) });
  }
  if (richiestaPrimaDellaVersione !== undefined && piano.properties === 0) {
    const avvisoProprieta = 'Nessuna Proprietà del backtest da applicare: la versione appena caricata usa quelle scritte nel codice (capitale, commissioni, size), quindi i numeri possono non tornare';
    sullaVersione = { ...sullaVersione, properties_warning: avvisoProprieta };
    await nota(avvisoProprieta);
  }
  const reqPrimaDelContesto = await richiestaCorrente();
  const contesto = await applicaContestoRun(
    { symbol: bt.symbol, timeframe: bt.timeframe, period_start: bt.period_start, period_end: bt.period_end },
    { getChartState, setSymbol, setTimeframe, setCustomPeriod, readTestPeriod, ensureTesterPanel, sleep },
  );
  periodo = contesto.periodo;
  if (contesto.problemi.length) return fail(contesto.problemi[0].kind, contesto.problemi[0].detail, appliedSoFar());

  // Baseline DOPO il contesto e PRIMA del set: e' la firma contro cui si giudica se il pannello
  // si e' mosso. Un cambio di symbol/timeframe/periodo lascia il report obsoleto: si rinfresca
  // prima, altrimenti la baseline sarebbe quella del contesto precedente.
  const periodoRistretto = !!(giornoISO(bt.period_start) && giornoISO(bt.period_end));
  const leggi = (id) => leggiMetricheEffettive(id, { readReportFor, readPanelMetrics, periodoRistretto });
  // Dal 2026-11-23 il rinfresco aspetta che la richiesta partita col cambio di contesto ATTERRI: su
  // quattro anni di M5 impiega 5-7 s, e in quel tempo il pannello mostra il report di prima.
  // La prova e' una richiesta PIU' RECENTE di quella letta prima del cambio, atterrata.
  // Una versione appena caricata vale come un cambio di contesto: il pannello non dice di quale studio
  // sono i numeri.
  const versioneNuova = richiestaPrimaDellaVersione !== undefined;
  const ricalcoloAtteso = contesto.contestoCambiato || versioneNuova;
  const daSuperare = contesto.contestoCambiato ? reqPrimaDelContesto : versioneNuova ? richiestaPrimaDellaVersione : null;
  const sincPrima = (ricalcoloAtteso && daSuperare === null)
    ? NON_SINCRONIZZABILE
    : versioneNuova
      ? await sincronizzaDopoVersione({ sincronizza, aggiornaReport: aggiornaReportSeObsoleto, richiestaDopo: daSuperare })
      : await sincronizza({ richiestaDopo: daSuperare });
  if (versioneNuova && sincPrima.attuale === 'provato') await segnoReport.togli(entity_id);
  // Senza richieste da contare il segno si toglie a misura fatta, come in btProva.js.
  const segnoAllaFine = versioneNuova && (richiestaPrimaDellaVersione === null || (sincPrima.disponibile && !sincPrima.deep));
  if (sincPrima.disponibile && sincPrima.deep) {
    if (!sincPrima.ok) return fail(...reportNonArrivato(sincPrima), appliedSoFar());
    // Contesto cambiato ma nessun ricalcolo fatto ne' chiesto: non c'e' prova, resta il rinfresco di prima.
    if (sincPrima.attuale === 'senza_richiesta') await aggiornaReportSeObsoleto();
  } else if (ricalcoloAtteso) {
    await aggiornaReportSeObsoleto();
  }
  const prima = await leggi(entity_id);
  const baselineFp = fpNotoO(null, prima?.success !== false ? prima?.metrics : null);
  // Se il chart e' GIA' sui valori richiesti, non ricalcolare e' corretto e l'identita' con la
  // baseline non e' un sintomo.
  const valoriPrima = await readInputValues(entity_id);
  const deltaReale = !Object.entries(piano.resolved).every(([id, v]) => stessoValore(v, valoriPrima[id]));

  const reqPrimaDegliInput = deltaReale ? await richiestaCorrente() : null;
  const setResult = await setInputs({ entity_id, inputs: piano.resolved });
  inputsSet = true;
  if (setResult.missing?.length) {
    return fail('inputs_not_applied', `id non accettati dalla strategia: ${setResult.missing.join(', ')}`, appliedSoFar());
  }

  // Si aspetta che TradingView dichiari il report ATTUALE (banner sparito), poi la fine del
  // ricalcolo. Vedi backtest.js per le misure dal vivo.
  // ⛔ LO STATO DELLA STRATEGIA SI CHIEDE, NON SI DEDUCE ⛔
  // Scrivere un input puo' ROMPERE lo studio (tipo sbagliato su una versione diversa, modello degli
  // input collassato: TradingView dice "Can't parse pine"). Uno studio rotto non produce report, e
  // da fuori e' identico a una strategia che semplicemente non fa trade: senza questa domanda si
  // registra "0 trade" come risultato e si dichiara riuscito.
  // Successo il 2026-09-04 sul #1050: comando COMPLETATO, badge rosso sul chart, tester a 0 trade
  // contro i 124 del backtest, e nessun errore da nessuna parte.
  const statoDopoSet = await statoStudio(entity_id, readStudyStatus);
  if (statoDopoSet) {
    return fail('strategy_in_error', `dopo aver applicato gli input la strategia e' in errore di runtime su TradingView: "${statoDopoSet}". Il chart e' rimasto con questi input: ricarica la strategia (o rimetti la versione con cui il backtest e' stato misurato) prima di rileggerne le metriche.`, appliedSoFar());
  }

  // «Banner sparito» non e' «report attuale»: il banner sparisce al click, e non compare affatto se
  // l'input cambia mentre un'altra richiesta e' in volo (e' il "banner arrivato dopo" del #1009).
  let report;
  // `senza_richiesta` (TradingView non chiede ne' fa nessun ricalcolo) non e' una prova: si resta
  // sulle attese di prima con le loro reti.
  const sincDopo = (deltaReale && reqPrimaDegliInput === null)
    ? NON_SINCRONIZZABILE
    : await sincronizza({ richiestaDopo: reqPrimaDegliInput });
  if (sincDopo.disponibile && sincDopo.deep && sincDopo.ok && sincDopo.attuale === 'senza_richiesta') {
    report = await attendiReportAggiornato({ timeoutMs: Math.max(recalc_timeout_ms, 30000) });
  } else if (sincDopo.disponibile && sincDopo.deep) {
    if (!sincDopo.ok) return fail(...reportNonArrivato(sincDopo), appliedSoFar());
    report = { aggiornato: true, click: sincDopo.click, sincronizzato: true };
  } else {
    report = await attendiReportAggiornato({ timeoutMs: Math.max(recalc_timeout_ms, 30000) });
  }
  if (report.click > 0) await nota('report obsoleto → premuto "Aggiorna report"');
  const { results: results0 } = await waitForRecalc(entity_id, baselineFp, {
    readReport: leggi, readLoading: readStrategyLoading, sleep, timeoutMs: recalc_timeout_ms,
    // Con la richiesta gia' vista atterrare non c'e' un ricalcolo da aspettare che parta.
    ...(report.sincronizzato && { startGraceMs: 0 }),
  });
  let results = results0;
  let avviso = null;

  // Metriche identiche alla baseline DOPO aver chiesto un cambiamento: quasi sempre e' il
  // pannello che non si e' ancora ridisegnato (il banner sparisce a calcolo finito, il DOM si
  // ridipinge dopo). Si rilegge invece di scrivere: se i numeri si muovono era stale; se non si
  // muovono nemmeno insistendo e il banner e' sparito, l'identita' e' vera (C4). Banner ancora su
  // = ricalcolo mai partito, si insiste di piu' e, se non basta, e' `stale_metrics`.
  if (report.sincronizzato) {
    // La richiesta di questi input e' partita ed e' atterrata: se i numeri coincidono con quelli di
    // prima l'identita' e' provata, e rileggere costerebbe solo tempo.
    if (deltaReale && results?.metrics && fingerprint(results.metrics) === baselineFp) {
      avviso = 'metriche identiche alla configurazione precedente (report ricalcolato e attuale)';
    }
  } else if (deltaReale && results?.metrics && fingerprint(results.metrics) === baselineFp) {
    const corsaColRidisegno = report.aggiornato;
    const ri = await rileggiFinoACambio(entity_id, baselineFp, {
      leggiMetriche: leggi, periodoRistretto, sleep, aggiornaReport: aggiornaReportSeObsoleto,
      ...(corsaColRidisegno ? { tentativi: 4, attesaMs: 1000 } : {}),
    });
    if (ri.cambiato) {
      results = ri.results;
      avviso = `pannello in ritardo, metriche rilette al tentativo ${ri.tentativi}`;
    } else if (!report.aggiornato) {
      return fail('stale_metrics', 'TradingView dichiara ancora il report obsoleto e le metriche sono quelle della configurazione precedente', appliedSoFar());
    } else {
      avviso = 'metriche identiche alla configurazione precedente (report dichiarato attuale)';
    }
  }
  // ⛔ IL REPORT DEVE ESSERE ATTUALE QUANDO LO LEGGO, NON PRIMA ⛔
  // Il banner «Il report e' obsoleto» compare ~200 ms dopo il cambio, ma non e' un istante preciso:
  // con un periodo di test personalizzato puo' arrivare DOPO che il ricalcolo sembrava finito. La
  // prima attesa lo ha gia' cercato una volta e, non trovandolo ancora, ha dichiarato il report
  // attuale in buona fede. Si guarda un'ultima volta, qui, con le metriche in mano: se il banner
  // c'e' si preme e si rilegge, altrimenti si consegnerebbero i numeri di prima con l'etichetta di
  // adesso — e all'utente resta il pannello che dice "obsoleto" su un comando riuscito.
  // Misurato il 2026-09-04 sul #1009: periodo e input applicati, banner mai premuto.
  let ultimoGiro;
  if (report.sincronizzato) {
    const sincFine = await sincronizza();
    if (sincFine.disponibile && sincFine.deep && !sincFine.ok) return fail(...reportNonArrivato(sincFine), appliedSoFar());
    // Se a questo punto il modello non si legge piu', l'ultima occhiata la da' il banner, come prima.
    ultimoGiro = sincFine.disponibile
      ? { aggiornato: true, click: sincFine.click || 0 }
      : await attendiReportAggiornato({ timeoutMs: Math.max(recalc_timeout_ms, 30000) });
  } else {
    ultimoGiro = await attendiReportAggiornato({ timeoutMs: Math.max(recalc_timeout_ms, 30000) });
  }
  if (ultimoGiro.click > 0) {
    await nota(`report tornato obsoleto → premuto "Aggiorna report"${ultimoGiro.click > 1 ? ` (${ultimoGiro.click}x)` : ''}`);
    const fpPrima = results?.metrics ? fingerprint(results.metrics) : null;
    const { results: dopoClick } = await waitForRecalc(entity_id, fpPrima, {
      readReport: leggi, readLoading: readStrategyLoading, sleep, timeoutMs: recalc_timeout_ms,
    });
    if (dopoClick?.success !== false && Object.keys(dopoClick?.metrics || {}).length) {
      // Se i numeri si sono mossi, qualunque conclusione tratta prima del click era prematura:
      // l'avviso lo dice, e sostituisce quello precedente invece di accodarsi.
      const cambiato = fingerprint(dopoClick.metrics) !== fpPrima;
      results = dopoClick;
      if (cambiato) avviso = 'report aggiornato al secondo giro: il banner e comparso dopo il primo ricalcolo';
    }
  }

  if (!results || results.success === false) {
    return fail('metrics_unreadable', results?.error || 'metriche non leggibili', appliedSoFar());
  }
  if (segnoAllaFine) await segnoReport.togli(entity_id);

  const actual = await readInputValues(entity_id);
  if (!Object.keys(actual).length) return fail('inputs_unreadable', INPUT_ILLEGGIBILI, appliedSoFar());
  const byId = new Map(info.map((i) => [i.id, i]));
  const mismatches = [];
  for (const [id, expected] of Object.entries(piano.resolved)) {
    const got = actual[id];
    if (!stessoValore(expected, got)) mismatches.push({ id, key: byId.get(id)?.name ?? id, expected, actual: got ?? null });
  }

  const periodoFinale = await readTestPeriod();
  const metrics = results.metrics || {};
  const tt = Number(metrics.total_trades);
  const np = Number(metrics.net_profit);
  const btNet = Number(bt.net_profit);
  const vs_backtest = {
    total_trades_delta: Number.isFinite(tt) ? tt - Math.round(Number(bt.total_trades) || 0) : null,
    net_profit_delta_pct: Number.isFinite(np) && Number.isFinite(btNet)
      ? (btNet === 0 ? np : (np - btNet) / Math.abs(btNet)) : null,
  };
  // Con l'account preso altrove a meta' i numeri possono essere rimasti quelli di prima.
  const guasto = await guastoPagina().catch(() => null);
  if (guasto) return fail(guasto.kind, guasto.detail, appliedSoFar());

  const code = [
    mismatches.length ? `${mismatches.length} input non confermati` : null,
    piano.properties_skipped.length ? `Proprietà saltate: ${piano.properties_skipped.join(', ')}` : null,
    avviso,
  ].filter(Boolean);
  await nota(`Tester: ${Number.isFinite(tt) ? tt : '?'} trade (backtest: ${bt.total_trades})${code.length ? ` — ${code.join('; ')}` : ''}`);

  return {
    ok: true, entity_id,
    applied: {
      symbol: bt.symbol, timeframe: String(bt.timeframe),
      period_applied: periodoFinale?.label || periodo?.label || null,
      inputs: piano.inputs, properties: piano.properties,
    },
    ...(piano.properties_skipped.length && { properties_skipped: piano.properties_skipped }),
    // Un valore mai misurato non si scrive, ma va detto: e' una differenza fra il chart e il backtest.
    ...(piano.null_skipped?.length && { null_skipped: piano.null_skipped }),
    // I colori non si scrivono (vedi resolveInputKeys): si dice quali, perche' il chart li mostra
    // con i propri, ma non sono una differenza di risultato.
    ...(piano.colors_skipped?.length && { colors_skipped: piano.colors_skipped }),
    ...(vis?.wasHidden && { made_visible: true }),
    ...(avviso && { warning: avviso }),
    ...sullaVersione,
    mismatches, metrics, vs_backtest,
    metrics_source: results.source || null,
  };
}
