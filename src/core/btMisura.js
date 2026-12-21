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
  setStrategyVisibility as realSetStrategyVisibility,
} from './btChart.js';
import { applicaContestoRun, leggiMetricheEffettive, rileggiFinoACambio, fpNotoO } from './btProva.js';
import { classifyInputs, buildInputsPayload } from './btInputs.js';
import { resolveStrategyEntity } from './btCost.js';
import { stessoValore } from './btApply.js';
import { classeErrore, codiceGuasto } from './btErrori.js';
import {
  portaVersione, rimedioVersione, seSiRipete, elencoStudi as realElencoStudi, leggiDefault as realLeggiDefault,
  verificaVersione as realVerificaVersione, caricaVersione as realCaricaVersione,
} from './btVersione.js';
import { grindSession as realGrindSession } from './backtest.js';
import { guastoPagina as realGuastoPagina, causaVera } from './btPagina.js';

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
  strategy_in_error: () => 'La strategia sul grafico è in errore. Toglila e rimettila',
  study_runtime_error: () => 'La strategia va in errore su TradingView. Se è sul grafico toglila e rimettila',
  readback_mismatch: () => 'Un valore della configurazione non si è applicato. Controllalo nelle impostazioni della strategia',
  silent_noop: () => 'TradingView non ha ricalcolato dopo il cambio degli input. Controllali nelle impostazioni della strategia',
  unknown_input: () => 'La configurazione ha input che la strategia sul grafico non ha. Controlla i nomi',
  panel_unreadable: () => 'Il Tester di strategia non mostra numeri leggibili. Controlla che sia aperto sulla scheda delle metriche',
  baseline_unavailable: () => 'Il Tester di strategia non mostrava numeri prima della misura. Aspetta che il grafico finisca di caricarsi',
  runtime_error: () => 'Errore imprevisto durante la misura',
  not_measured: () => 'La misura si è fermata senza un risultato',
};

/** I codici che sono davvero un esito. Gli altri senza classe, a campagna aperta, sono guasti di passaggio. */
const ESITI = new Set(['zero_trades', 'not_a_measure', 'run_not_found', 'measurement_rejected', 'platform_rejected']);

const codiceDi = (testo) => /^\s*([a-z]+(?:_[a-z]+)+)\s*(?::\s*|$)/.exec(String(testo ?? ''));

/** `codice: dettaglio` → Fermo; senza codice in testa vale `ripiego`. */
function daTesto(testo, ripiego) {
  const m = codiceDi(testo);
  return m ? new Fermo(m[1], String(testo).slice(m[0].length)) : new Fermo(ripiego, String(testo ?? ''));
}

function daEccezione(e) {
  if (e?.kind) return e;
  const testo = String(e?.message ?? e);
  const guasto = codiceGuasto(e);
  // Del rifiuto della piattaforma basta lo stato: il corpo della risposta non serve.
  if (guasto) return new Fermo(guasto, guasto === 'tradingview_unreachable' ? testo : (/HTTP \d+/.exec(testo)?.[0] ?? ''));
  return daTesto(testo, 'runtime_error');
}

/**
 * La risposta di un fermo. `chiusa`: la campagna e' finita senza risultato e non si riprende, quindi un
 * guasto di TradingView non e' piu' `ambiente`, che vuol dire «riprendila»; il codice in testa resta.
 * Aperta, invece, una causa non riconosciuta (pagina ancora in caricamento…) vale `ambiente`.
 */
function rispostaFermo(e, chiusa = false) {
  const { kind } = e;
  const punto = (s) => String(s).trim().replace(/[.:;,]+$/, '');
  const frase = FRASI[kind]?.(e.message);
  const dettaglio = punto(e.message);
  const corpo = frase ? `${punto(frase)}.${dettaglio ? ` Dettaglio: ${dettaglio}.` : ''}` : `${dettaglio}.`;
  let classe = classeErrore(kind);
  if (chiusa && classe === 'ambiente') classe = 'esito';
  if (!chiusa && classe === 'esito' && !ESITI.has(kind)) classe = 'ambiente';
  const poi = chiusa ? ' Questa misura è chiusa: tolta la causa, lanciane una nuova.'
    : classe === 'esito' ? '' : ' La misura resta in coda: poi riprendi la campagna.';
  return { ok: false, classe, error: `${kind}: ${corpo}${poi}` };
}

/** I numeri coi nomi (e i valori) del backtest sulla piattaforma, piu' periodo e costi. */
function numeri(bt, misura, avvisi = {}) {
  const presi = ['symbol', 'timeframe', 'period_start', 'period_end', 'net_profit', 'net_profit_pct', 'max_drawdown',
    'max_drawdown_pct', 'win_rate', 'profit_factor', 'total_trades', 'sharpe', 'sortino'];
  return {
    ...Object.fromEntries(presi.map((k) => [k, bt[k] ?? null])),
    zero_cost: misura.zero_cost ?? null,
    conditions_read: misura.conditions_read === true,
    commission: bt.execution_context?.commission ?? null,
    slippage_ticks: bt.execution_context?.slippage_ticks ?? null,
    ...avvisi,
  };
}

/** La campagna e' gia' finita? La risposta, oppure null se la misura e' ancora da fare. */
async function esitoGiaScritto(stato, api, { guasto = null, avvisi } = {}) {
  if (stato.status === 'explored') return null;
  const misura = stato.measure ?? {};
  if (misura.backtest_id) {
    const bt = await api.getBacktest(misura.backtest_id);
    return { ok: true, backtest_id: misura.backtest_id, metrics: numeri(bt, misura, avvisi) };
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
  const fine = { nascosta: null }; // la strategia accesa per misurare: si rimette nascosta comunque vada
  try {
    return await esegui(opts, deps, fine);
  } catch (e) {
    const { kind, message } = daEccezione(e);
    if (ESITI.has(kind)) return rispostaFermo(new Fermo(kind, message));
    const vera = await causaVera({ kind, detail: message }, deps.guastoPagina);
    return rispostaFermo(new Fermo(vera.kind, vera.detail));
  } finally {
    if (fine.nascosta) await (deps.setStrategyVisibility ?? realSetStrategyVisibility)(fine.nascosta, false).catch(() => {});
  }
}

async function esegui({ campaign_id, command_id = null }, deps, fine) {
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
    segnoProprieta = segnoPerDefault(readDeepState, '__paProprietaDelCodice'),
    verificaVersione = realVerificaVersione, caricaVersione = realCaricaVersione, elencoStudi = realElencoStudi, grindSession = realGrindSession,
    guastoPagina = realGuastoPagina,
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
  // Con l'account in uso altrove un'aggiunta resterebbe appesa: ci si ferma prima.
  const pagina = await guastoPagina();
  if (pagina) throw new Fermo(pagina.kind, pagina.detail);
  // Sul grafico una strategia sola: il pannello del tester mostra i numeri di una, e non dice quale.
  const strategie = async () => {
    const studi = await elencoStudi();
    if (!studi) throw new Fermo('tradingview_unreachable', 'l\'elenco degli studi sul grafico non si legge');
    return studi.filter((s) => s.strategia);
  };
  const troppe = (altre) => new Fermo('strategy_ambiguous', `Sul grafico deve esserci solo la strategia da misurare, «${name}». ${altre.length === 1 ? 'Togli questa' : 'Togli queste'}: ${altre.map((s) => `«${s.name}»`).join(', ')}`);
  const sua = (s) => String(s.name ?? '').trim().toLowerCase() === String(name).trim().toLowerCase();
  const presenti = await strategie();
  if (presenti.length > 1) {
    const altre = presenti.filter((s) => !sua(s));
    throw presenti.length - altre.length > 1 ? new Fermo('strategy_ambiguous', `Sul grafico «${name}» c'è più di una volta: lasciane una sola${altre.length ? ` e togli anche ${altre.map((s) => `«${s.name}»`).join(', ')}` : ''}`)
      : troppe(altre);
  }
  // Il titolo puo' essere un altro (progetto rinominato): a dire se e' lei e' il codice.
  const titolo = presenti[0]?.name ?? name;
  if (presenti.length && !sua(presenti[0])) {
    const { ok, motivo } = await verificaVersione({ entity_id: presenti[0].id, version_id: versione.id }, { api });
    if (ok === false) throw troppe(presenti);
    if (ok !== true) throw new Fermo('version_unverified', `Sul grafico c'è «${titolo}» e non riesco a controllare se è la strategia da misurare, «${name}»: se non è lei, toglila. Motivo: ${motivo}`);
  }

  const trovata = resolveStrategyEntity(await getChartState(), titolo);
  // Una strategia in errore puo' essere solo la versione sbagliata: prima si prova a mettere la giusta.
  const inErrore = trovata.error?.kind === 'strategy_in_error' ? trovata.error : null;
  const manca = !presenti.length && trovata.error?.kind === 'strategy_not_on_chart';
  if (trovata.error && !inErrore && !manca) throw new Fermo(trovata.error.kind, trovata.error.detail);

  const richiestaCorrente = () => riferimentoRichiesta({ readDeepState, sleep, now, timeoutMs: ATTESA_MS });
  const leggiProprieta = async (id, elencoInput) => {
    const { properties } = buildInputsPayload(elencoInput, await readInputValues(id));
    return Object.fromEntries(Object.entries(properties).filter(([, x]) => x !== null && x !== undefined));
  };
  // Se ci si ferma prima della fine, la ripresa trova la versione gia' caricata: deve poter dire lo stesso
  // che le Proprieta' sono quelle del codice. Il segno porta i valori: cambiati a mano, non vale piu'.
  const segnaProprieta = async (c) => {
    if (c?.proprieta_default) await segnoProprieta.metti(c.entity_id, JSON.stringify(await leggiProprieta(c.entity_id, await readInputsInfo(c.entity_id))));
  };
  let v;
  if (manca) {
    // Prima del pannello: senza una strategia il tester puo' non aprirsi.
    await nota(`Sul grafico la strategia non c'è: aggiungo la versione ${versione.version_number}`);
    const riferimento = await richiestaCorrente();
    const aMano = rimedioVersione(versione.version_number).split(', poi togli')[0];
    const c = await caricaVersione({ nome: name, version_id: versione.id, riferimento }, { api });
    if (c.definitivo) throw new Fermo(c.definitivo, `La strategia non è sul grafico e aggiungerla non è riuscito: ${c.motivo}. ${c.rimedio}`);
    if (!c.ok && !c.assente) throw new Fermo(c.guasto ?? 'version_not_loaded', `La strategia non è sul grafico e aggiungerla non è riuscito: ${c.motivo}. ${seSiRipete(aMano)}`);
    if (!c.ok) throw new Fermo('strategy_not_on_chart', `La strategia non è sul grafico e non sono riuscito ad aggiungerla: ${c.motivo}. ${aMano}`);
    await segnaProprieta(c);
    // Senza riferimento non c'e' niente da superare, e su un grafico vuoto non c'erano numeri di prima.
    if (riferimento === null) await segnoReport.togli(c.entity_id);
    v = { entity_id: c.entity_id, caricata: c };
  }

  // Il riferimento delle richieste sta nel pannello del tester: va aperto prima di cambiare qualcosa.
  const pronto = await preparaTradingView();
  if (!pronto.ok) throw new Fermo(pronto.error.kind, pronto.error.detail);
  if (pronto.nota) await nota(pronto.nota);

  if (!v) {
    await nota(`Controllo che sul grafico ci sia la versione ${versione.version_number}`);
    v = await portaVersione(
      { entity_id: trovata.entity_id, versione, soggetto: 'La misura è', mantieni_proprieta: true, riferimento: await richiestaCorrente() },
      { api, nota, verificaVersione, caricaVersione },
    );
    if (v.errore) throw new Fermo(v.guasto ?? 'version_mismatch', v.errore);
    await segnaProprieta(v.caricata);
    if (inErrore && !v.caricata) throw new Fermo(inErrore.kind, inErrore.detail);
  }
  const { entity_id } = v;
  if (v.caricata) {
    const altre = (await strategie()).filter((s) => s.id !== entity_id);
    if (altre.length) throw troppe(altre);
    const tester = await ensureTesterPanel();
    if (!tester.ok) throw new Fermo('panel_not_open', tester.error || 'pannello non pronto');
  }
  // Una strategia nascosta non ha report.
  const vis = await ensureVisibleFor(entity_id);
  if (vis.wasHidden) fine.nascosta = entity_id;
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
    // Un valore di un altro tipo, scritto, rompe la strategia: vale come non letto. Lo stesso dove il
    // valore di adesso non si legge: non si sa di che tipo e', e scriverci sopra e' cio' che la rompe.
    // Un default vuoto con niente impostato e' gia' il default (i timeframe vuoti si rileggono null).
    const vuoto = (x) => x?.def === '' && x.val === undefined;
    const illeggibili = logica.filter(({ id }) => {
      const x = letti[id] ?? {};
      return x.def === undefined || x.def === null || (!vuoto(x) && !stessoValore(x.def, x.val) && typeof x.def !== typeof x.val);
    });
    if (illeggibili.length) {
      throw new Fermo('strategy_default_unreadable', `Non riesco a leggere il valore di questi input: ${elenco(illeggibili)}. Controllali nelle impostazioni della strategia`);
    }
    return logica.map((i) => ({ ...i, ...letti[i.id] })).filter((i) => !vuoto(i) && !stessoValore(i.def, i.val));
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
  const lette = await leggiProprieta(entity_id, info);
  const proprietaDefault = v.caricata?.proprieta_default || await segnoProprieta.leggi(entity_id) === JSON.stringify(lette);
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
          caricaVersione: async () => ({ ok: false, definitivo: 'version_mismatch', motivo: 'la versione sul grafico è cambiata durante la misura', rimedio: 'Cosa fare: non toccare il grafico durante la misura, e rilancia' }),
        },
      );
      const riga = grind.rows?.find((r) => r.status !== 'done');
      const fermo = grind.stopped_reason;
      if (codiceDi(riga?.error)) guasto = daTesto(riga.error.replace(/ \(run rimessa in coda\)$/, ''));
      else if (fermo) guasto = new Fermo(fermo.kind, fermo.detail);
    } catch (e) { guasto = daEccezione(e); }
  }

  // ── 7. Fa fede lo stato riletto ──
  const version_warning = v.avviso ?? grind?.version_warning;
  const avvisi = { ...(version_warning && { version_warning }), ...(proprietaDefault && { proprieta_default: true }) };
  const esito = await esitoGiaScritto(await api.campaignState(campaign_id), api, { guasto, avvisi });
  if (esito?.ok) await segnoProprieta.togli(entity_id);
  return esito ?? rispostaFermo(guasto ?? new Fermo('not_measured', ''));
}
