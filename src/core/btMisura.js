/**
 * `bt_measure`: una campagna di sola misura dall'inizio alla fine, senza modello.
 *
 * I passi sono fissi: stato, strategia, versione, mercato e periodo, input ai default del codice,
 * Proprieta' alla piattaforma, bt_grind sull'unica run, stato riletto. Prima di bt_grind la run non e'
 * mai segnata: qualunque fermo la lascia in coda e la campagna si riprende.
 *
 * bt_grind applica solo i valori scritti nella configurazione della run e lascia il resto com'e': senza
 * i default misurerebbe cio' che qualcuno ha lasciato sul grafico. E siccome qui mercato, periodo e input
 * cambiano PRIMA di lui, che quindi non vede nessun cambiamento, la prova che il report e' di adesso va
 * pretesa qui (`conProva`).
 */
import { preparaPerDefault } from './btPronto.js';
import { setInputs as realSetInputs } from './indicators.js';
import { setSymbol as realSetSymbol, setTimeframe as realSetTimeframe, getState as realGetState } from './chart.js';
import { setCustomPeriod as realSetCustomPeriod, readTestPeriod as realReadTestPeriod } from './btPeriod.js';
import {
  readPanelMetrics as realReadPanelMetrics, ensureTesterPanel as realEnsureTesterPanel,
  attendiReportAggiornato as realAttendiReport, aggiornaReportSeObsoleto as realAggiornaReport,
  reportObsoleto as realReportObsoleto,
} from './btPanel.js';
import {
  readDeepState as realReadDeepState, sincronizzaReport, sincronizzaDopoVersione, riferimentoRichiesta,
  segnoPerDefault, spiegaReportMancante, rimedioRifiutoTv,
} from './btDeep.js';
import {
  readInputsInfo as realReadInputsInfo, readInputValues as realReadInputValues, readReportFor as realReadReportFor,
  readStudyStatus as realReadStudyStatus, ensureVisibleFor as realEnsureVisibleFor,
} from './btChart.js';
import { applicaContestoRun, leggiMetricheEffettive, rileggiFinoACambio, fpNotoO } from './btProva.js';
import { classifyInputs, buildInputsPayload } from './btInputs.js';
import { resolveStrategyEntity } from './btCost.js';
import { stessoValore } from './btApply.js';
import { classeErrore } from './btErrori.js';
import {
  portaVersione, leggiDefault as realLeggiDefault,
  verificaVersione as realVerificaVersione, caricaVersione as realCaricaVersione,
} from './btVersione.js';
import { grindSession as realGrindSession } from './backtest.js';

const ATTESA_MS = 60000;
const realSleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Un passo che non si puo' fare: `kind` e' il codice in testa all'errore. */
class Fermo extends Error {
  constructor(kind, detail) { super(detail); this.kind = kind; }
}

/** Cosa e' successo e cosa fare, per i codici il cui dettaglio da solo non lo dice. */
const FRASI = {
  tradingview_unreachable: () => 'Non riesco a parlare con TradingView. Controlla che sia aperto su un grafico',
  platform_unreachable: () => 'La piattaforma non risponde. Controlla la connessione',
  platform_rejected: () => 'La piattaforma ha rifiutato la richiesta. Controlla che la campagna esista e che questo utente la possa modificare',
  window_hidden: () => 'La finestra di TradingView è nascosta. Portala in primo piano',
  panel_not_open: () => 'Il Tester di strategia non si apre. Aprilo tu su TradingView, in basso',
  symbol_not_applied: () => 'TradingView non è passato al mercato della misura. Controlla che il grafico risponda',
  timeframe_not_applied: () => 'TradingView non è passato al timeframe della misura. Controlla che il grafico risponda',
  period_not_applied: () => 'TradingView non ha messo il periodo della misura. Controlla che il Tester di strategia sia aperto e risponda',
  report_not_synced: () => `Il report nuovo non è arrivato. ${spiegaReportMancante('richiesta_non_partita').rimedio}`,
  stale_metrics: () => 'Il Tester di strategia mostra ancora i numeri di prima. Premi "Aggiorna report" e aspetta quelli nuovi',
  deep_backtest_error: (d) => `TradingView ha rifiutato il calcolo. ${rimedioRifiutoTv(d)}`,
  zero_trades: () => 'La strategia non ha fatto nessun trade nel periodo. Controlla leva e size nelle Proprietà, e che non sia in errore',
  strategy_not_on_chart: () => 'La strategia non è sul grafico. Aggiungila da «I miei script»',
  strategy_ambiguous: () => 'Sul grafico la strategia c\'è più di una volta. Lasciane una sola',
  strategy_in_error: () => 'La strategia sul grafico è in errore. Toglila e rimettila',
  study_runtime_error: () => 'La strategia sul grafico è andata in errore. Toglila e rimettila',
  readback_mismatch: () => 'Un valore della configurazione non si è applicato. Controllalo nelle impostazioni della strategia',
  silent_noop: () => 'TradingView non ha ricalcolato dopo il cambio degli input. Controllali nelle impostazioni della strategia',
  unknown_input: () => 'La configurazione ha input che la strategia sul grafico non ha. Controlla i nomi',
  runtime_error: () => 'Errore imprevisto durante la misura',
};

const codiceDi = (testo) => /^\s*([a-z]+(?:_[a-z]+)+)\s*(?::\s*|$)/.exec(String(testo ?? ''));

/** `codice: dettaglio` → Fermo; senza codice in testa vale `ripiego`. */
function daTesto(testo, ripiego) {
  const m = codiceDi(testo);
  return m ? new Fermo(m[1], String(testo).slice(m[0].length)) : new Fermo(ripiego, String(testo ?? ''));
}

function daEccezione(e) {
  if (e?.kind) return e;
  const testo = String(e?.message ?? e);
  // Gli errori del client (pinealgos.js): del rifiuto basta lo stato, il corpo della risposta non serve.
  const rete = /^(?:GET|POST|PATCH|PUT) \S+ → (?:HTTP (\d+))?/.exec(testo);
  if (rete) {
    const http = Number(rete[1]) || null;
    return new Fermo(http >= 400 && http < 500 && http !== 429 ? 'platform_rejected' : 'platform_unreachable', http ? `HTTP ${http}` : '');
  }
  if (/\bCDP\b|WebSocket|ECONNREFUSED|No TradingView chart target/i.test(testo)) return new Fermo('tradingview_unreachable', testo);
  return daTesto(testo, 'runtime_error');
}

/**
 * La risposta di un fermo. `chiusa`: la campagna e' finita senza risultato e non si riprende, quindi un
 * guasto di TradingView non e' piu' `ambiente`, che vuol dire «riprendila»; il codice in testa resta.
 */
function rispostaFermo(e, chiusa = false) {
  const { kind } = e;
  const punto = (s) => String(s).trim().replace(/[.:;,]+$/, '');
  const frase = FRASI[kind]?.(e.message);
  const dettaglio = punto(e.message);
  const corpo = frase ? `${punto(frase)}.${dettaglio ? ` Dettaglio: ${dettaglio}.` : ''}` : `${dettaglio}.`;
  const classe = classeErrore(kind);
  const poi = chiusa ? ' Questa misura è chiusa: tolta la causa, lanciane una nuova.'
    : classe === 'esito' ? '' : ' La misura resta in coda: poi riprendi la campagna.';
  return { ok: false, classe: chiusa && classe === 'ambiente' ? 'esito' : classe, error: `${kind}: ${corpo}${poi}` };
}

/** I numeri coi nomi (e i valori) del backtest sulla piattaforma, piu' periodo e costi. */
function numeri(bt, misura, version_warning) {
  const presi = ['symbol', 'timeframe', 'period_start', 'period_end', 'net_profit', 'net_profit_pct', 'max_drawdown',
    'max_drawdown_pct', 'win_rate', 'profit_factor', 'total_trades', 'sharpe', 'sortino'];
  return {
    ...Object.fromEntries(presi.map((k) => [k, bt[k] ?? null])),
    zero_cost: misura.zero_cost ?? null,
    conditions_read: misura.conditions_read === true,
    commission: bt.execution_context?.commission ?? null,
    slippage_ticks: bt.execution_context?.slippage_ticks ?? null,
    ...(version_warning && { version_warning }),
  };
}

/** La campagna e' gia' finita? La risposta, oppure null se la misura e' ancora da fare. */
async function esitoGiaScritto(stato, api, { guasto = null, version_warning } = {}) {
  if (stato.status === 'explored') return null;
  const misura = stato.measure ?? {};
  if (misura.backtest_id) {
    const bt = await api.getBacktest(misura.backtest_id);
    return { ok: true, backtest_id: misura.backtest_id, metrics: numeri(bt, misura, version_warning) };
  }
  if (guasto) return rispostaFermo(guasto, true);
  return rispostaFermo(misura.failure ? daTesto(misura.failure, 'not_measured')
    : new Fermo('measure_closed', 'La campagna è stata chiusa prima di avere un risultato'), true);
}

/**
 * @param {{campaign_id: number, command_id?: number|null}} opts
 * @returns {Promise<{ok: true, backtest_id: number, metrics: object} | {ok: false, classe: 'ambiente'|'configurazione'|'esito', error: string}>}
 */
export async function misuraCampagna(opts, deps = {}) {
  try {
    return await esegui(opts, deps);
  } catch (e) {
    return rispostaFermo(daEccezione(e));
  }
}

async function esegui({ campaign_id, command_id = null }, deps) {
  const {
    api,
    getChartState = realGetState, setSymbol = realSetSymbol, setTimeframe = realSetTimeframe,
    setCustomPeriod = realSetCustomPeriod, readTestPeriod = realReadTestPeriod,
    ensureTesterPanel = realEnsureTesterPanel, preparaTradingView = preparaPerDefault(ensureTesterPanel),
    ensureVisibleFor = realEnsureVisibleFor, readStudyStatus = realReadStudyStatus,
    readInputsInfo = realReadInputsInfo, readInputValues = realReadInputValues, leggiDefault = realLeggiDefault,
    setInputs = realSetInputs, readPanelMetrics = realReadPanelMetrics, readReportFor = realReadReportFor,
    attendiReportAggiornato = realAttendiReport, aggiornaReportSeObsoleto = realAggiornaReport,
    readDeepState = realReadDeepState, reportObsoleto = realReportObsoleto, segnoReport = segnoPerDefault(readDeepState),
    verificaVersione = realVerificaVersione, caricaVersione = realCaricaVersione, grindSession = realGrindSession,
    sleep = realSleep, now = () => performance.now(),
  } = deps;
  const nota = (m) => api.progress(command_id, m);

  // ── 1. Lo stato ──
  await nota('Leggo lo stato della misura');
  const stato = await api.campaignState(campaign_id);
  if (stato?.kind !== 'measure') {
    throw new Fermo('not_a_measure', `La campagna #${campaign_id} è una ricerca, non una sola misura: riprendila dalla sua pagina`);
  }
  const giaFatta = await esitoGiaScritto(stato, api);
  if (giaFatta) return giaFatta;

  // Una run `running` e' di un tentativo interrotto: si riprende quella. Va rimessa in coda subito,
  // perche' la piattaforma scrive le Proprieta' solo sulle run in coda.
  const daFare = (stato.finalists?.runs ?? []).find((r) => r.status === 'pending' || r.status === 'running');
  if (!daFare) throw new Fermo('run_not_found', 'La campagna non ha una misura da eseguire: chiudila dalla sua pagina e lanciane una nuova');
  if (daFare.status === 'running') await api.reclaimRun(daFare.id);
  const run = await api.getRun(daFare.id);
  const versione = stato.expected_version;
  if (!versione?.id) throw new Fermo('version_mismatch', 'La piattaforma non dice quale versione misurare: chiudi la campagna e lanciane una nuova');
  const { name } = await api.getProject(stato.project_id);

  // ── 2. La strategia e la sua versione ──
  // Una strategia in errore puo' essere solo la versione sbagliata: prima si prova a mettere la giusta.
  const trovata = resolveStrategyEntity(await getChartState(), name);
  const inErrore = trovata.error?.kind === 'strategy_in_error' ? trovata.error : null;
  if (trovata.error && !inErrore) throw new Fermo(trovata.error.kind, trovata.error.detail);

  // Il riferimento delle richieste sta nel pannello del tester: va aperto prima di cambiare qualcosa.
  const pronto = await preparaTradingView();
  if (!pronto.ok) throw new Fermo(pronto.error.kind, pronto.error.detail);
  if (pronto.nota) await nota(pronto.nota);
  const richiestaCorrente = () => riferimentoRichiesta({ readDeepState, sleep, now, timeoutMs: ATTESA_MS });

  await nota(`Controllo che sul grafico ci sia la versione ${versione.version_number}`);
  const v = await portaVersione(
    { entity_id: trovata.entity_id, versione, soggetto: 'La misura è', mantieni_proprieta: true, riferimento: await richiestaCorrente() },
    { api, nota, verificaVersione, caricaVersione },
  );
  if (v.errore) throw new Fermo('version_mismatch', v.errore);
  if (inErrore && !v.caricata) throw new Fermo(inErrore.kind, inErrore.detail);
  const { entity_id } = v;
  if (v.caricata) {
    const tester = await ensureTesterPanel();
    if (!tester.ok) throw new Fermo('panel_not_open', tester.error || 'pannello non pronto');
  }
  // Una strategia nascosta non ha report.
  const vis = await ensureVisibleFor(entity_id);
  if (!vis.found || !vis.visible) throw new Fermo('strategy_hidden', 'La strategia sul grafico è nascosta e non riesco ad accenderla: accendila con l\'icona dell\'occhio');

  // ── La prova che il report e' di dopo il cambio ──
  const leggiMetriche = (id) => leggiMetricheEffettive(id, { readReportFor, readPanelMetrics, periodoRistretto: true });
  const sincronizza = (extra) => sincronizzaReport({
    readDeepState, reportObsoleto, cliccaAggiorna: () => aggiornaReportSeObsoleto({ tentativi: 1, attesaMs: 0 }),
    sleep, now, timeoutMs: ATTESA_MS, ...extra,
  });
  /**
   * Aspetta il report del cambio appena fatto; torna true se una richiesta nuova e' atterrata. `sempre`:
   * il cambio muove per forza i numeri (mercato, timeframe, periodo); un input puo' non muoverli.
   */
  const attendiReport = async (riferimento, firmaPrima, sempre) => {
    if (riferimento !== null) {
      const s = sempre
        ? await sincronizzaDopoVersione({ sincronizza, aggiornaReport: aggiornaReportSeObsoleto, richiestaDopo: riferimento })
        : await sincronizza({ richiestaDopo: riferimento });
      if (s.disponibile && s.deep) {
        if (!s.ok) throw s.motivo === 'errore_tradingview' ? new Fermo('deep_backtest_error', s.errore) : new Fermo('report_not_synced', spiegaReportMancante(s.motivo).cosa);
        if (s.attuale === 'provato') return true;
      }
    }
    // Senza richieste da contare restano il banner e i numeri.
    const banner = await attendiReportAggiornato({ timeoutMs: ATTESA_MS });
    const cambiato = firmaPrima !== null && (await rileggiFinoACambio(entity_id, firmaPrima, {
      leggiMetriche, sleep, aggiornaReport: aggiornaReportSeObsoleto, ...(!sempre && { tentativi: 4, attesaMs: 1000 }),
    })).cambiato;
    if (!cambiato && (!banner.aggiornato || (sempre && firmaPrima !== null))) throw new Fermo('stale_metrics', 'i numeri non sono cambiati');
    return false;
  };
  /**
   * Fa un cambio e ne pretende il report. Il segno nella pagina (btDeep.js) resta se ci si ferma a meta':
   * la chiamata dopo trova il grafico gia' a posto e senza il segno crederebbe ai numeri di prima.
   */
  const conProva = async (cambia, { sempre }) => {
    const segnoPrima = await segnoReport.leggi(entity_id);
    const riferimento = await richiestaCorrente();
    const m = await leggiMetriche(entity_id);
    await segnoReport.metti(entity_id, riferimento);
    const provato = await cambia() && await attendiReport(riferimento, fpNotoO(null, m?.success !== false ? m?.metrics : null), sempre);
    if (provato || segnoPrima === undefined) await segnoReport.togli(entity_id);
    else await segnoReport.metti(entity_id, segnoPrima);
  };

  // ── 3. Mercato, timeframe e periodo ──
  await conProva(async () => {
    const c = await applicaContestoRun(run, { getChartState, setSymbol, setTimeframe, setCustomPeriod, readTestPeriod, ensureTesterPanel, sleep });
    if (c.problemi.length) throw new Fermo(c.problemi[0].kind, c.problemi[0].detail);
    return c.contestoCambiato;
  }, { sempre: true });

  // ── 4. Gli input ai default del codice ──
  await nota('Riporto gli input ai default della versione');
  const info = await readInputsInfo(entity_id);
  const logica = classifyInputs(info).logic.filter((i) => i.type !== 'color');
  const elenco = (l) => l.map((i) => i.name || i.id).join(', ');
  const leggiDiversi = async () => {
    const letti = await leggiDefault(entity_id);
    if (!letti) throw new Fermo('strategy_default_unreadable', 'Non riesco a leggere i valori di partenza degli input. Togli la strategia dal grafico e rimettila');
    // Nessun valore: lo studio e' compromesso, e scriverci sopra non lo ripara.
    if (logica.length && logica.every((i) => letti[i.id]?.val === undefined)) {
      throw new Fermo('strategy_inputs_unreadable', 'TradingView non riesce a leggere gli input della strategia. Togli la strategia dal grafico e rimettila');
    }
    // Un valore di un altro tipo, scritto, rompe la strategia: vale come non letto.
    const illeggibili = logica.filter(({ id }) => {
      const { def, val } = letti[id] ?? {};
      return def === undefined || def === null || (val !== undefined && !stessoValore(def, val) && typeof def !== typeof val);
    });
    if (illeggibili.length) {
      throw new Fermo('strategy_default_unreadable', `Non riesco a leggere il valore di partenza di questi input: ${elenco(illeggibili)}. Controllali nelle impostazioni della strategia`);
    }
    return logica.map((i) => ({ ...i, ...letti[i.id] })).filter((i) => !stessoValore(i.def, i.val));
  };
  const diversi = await leggiDiversi();
  if (diversi.length) {
    await conProva(async () => {
      await setInputs({ entity_id, inputs: Object.fromEntries(diversi.map((i) => [i.id, i.def])) });
      return true;
    }, { sempre: false });
    const salute = await readStudyStatus(entity_id);
    if (!salute.ok) throw new Fermo('study_runtime_error', salute.error || 'errore di runtime');
    const rimasti = await leggiDiversi();
    if (rimasti.length) {
      throw new Fermo('inputs_not_applied', `TradingView non ha applicato il valore di partenza di questi input. Impostali a mano nelle impostazioni della strategia: ${rimasti.map((i) => `${i.name} = ${i.def}`).join(', ')}`);
    }
  }

  // ── 5. Le Proprieta' che ci sono, come condizioni della misura ──
  await nota('Leggo le Proprietà della strategia');
  const { properties } = buildInputsPayload(info, await readInputValues(entity_id));
  const lette = Object.fromEntries(Object.entries(properties).filter(([, x]) => x !== null && x !== undefined));
  if (!Object.keys(lette).length) throw new Fermo('strategy_properties_unreadable', 'Non riesco a leggere le Proprietà della strategia (capitale, commissioni, size). Togli la strategia dal grafico e rimettila');
  const registrate = await api.sendMeasurement(campaign_id, lette);
  if (!registrate.ok && registrate.reason_code !== 'measure_closed') {
    throw new Fermo('measurement_rejected', `La piattaforma non ha accettato le Proprietà della strategia: ${registrate.message}`);
  }

  // ── 6. La misura ──
  let guasto = null;
  let grind = null;
  if (registrate.ok) {
    await nota('Misuro la configurazione sul periodo di ricerca');
    try {
      grind = await grindSession(
        { session_id: stato.finalists.session_id, run_ids: [run.id], entity_id, command_id },
        {
          ...deps,
          // La nota (editor lasciato aperto) e' gia' stata scritta.
          preparaTradingView: async () => { const r = await preparaTradingView(); return r.ok ? { ok: true } : r; },
          // Default e Proprieta' appena scritti sono di QUESTO studio: qui la versione non si cambia piu'.
          caricaVersione: async () => ({ ok: false, motivo: 'la versione sul grafico è cambiata durante la misura' }),
        },
      );
      const riga = grind.rows?.find((r) => r.status !== 'done');
      const fermo = grind.stopped_reason;
      if (codiceDi(riga?.error)) guasto = daTesto(riga.error.replace(/ \(run rimessa in coda\)$/, ''));
      else if (fermo) guasto = new Fermo(fermo.kind, fermo.detail);
    } catch (e) { guasto = daEccezione(e); }
  }

  // ── 7. Fa fede lo stato riletto ──
  const esito = await esitoGiaScritto(await api.campaignState(campaign_id), api, { guasto, version_warning: v.avviso ?? grind?.version_warning });
  return esito ?? rispostaFermo(guasto ?? new Fermo('not_measured', 'La misura è finita senza un risultato. Riprendi la campagna'));
}
