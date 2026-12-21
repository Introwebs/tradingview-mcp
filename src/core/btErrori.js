/**
 * Di chi e' la colpa quando una misura non arriva in fondo.
 *
 * `ambiente`: TradingView non ha fatto quello che gli si chiedeva; la stessa run, piu' tardi, puo'
 * riuscire, quindi non va consumata. `configurazione`: finche' non cambia la richiesta o la strategia
 * fallira' sempre. `esito`: tutto il resto (zero trade, errori imprevisti).
 *
 * L'elenco `AMBIENTE` e i tetti sono gli stessi della piattaforma (app/Support/EnvironmentErrors.php),
 * che copre gli operatori con un MCP vecchio: si cambiano insieme.
 */
const AMBIENTE = new Set([
  'period_not_applied', 'panel_not_open', 'window_hidden', 'symbol_not_applied',
  'timeframe_not_applied', 'report_not_synced', 'stale_metrics', 'deep_backtest_error',
  'tradingview_unreachable', // caduta anche a meta' misura: la run torna in coda con questo motivo
  'session_disconnected', // l'account e' in uso su un altro dispositivo
  'version_not_loaded', // la pagina risponde ma la versione giusta non si carica; mai motivo di una run
  'panel_unreadable', 'baseline_unavailable', // il Tester non mostra numeri leggibili, a pagina viva
]);

// Ambiente anche questo, ma fuori dall'elenco condiviso: se la piattaforma non risponde, il motivo non le
// arriva come `failed`. Una run ci torna in coda solo per mano nostra, dopo averne riletto lo stato.
const PIATTAFORMA_GIU = 'platform_unreachable';

const CONFIGURAZIONE = /^(unknown_input|version_mismatch|version_code_unavailable|inputs_not_applied|readback_mismatch|study_runtime_error|commission_\w+|strategy_\w+)$/;

/** @returns {'ambiente'|'configurazione'|'esito'} */
export function classeErrore(kind) {
  if (AMBIENTE.has(kind) || kind === PIATTAFORMA_GIU) return 'ambiente';
  return CONFIGURAZIONE.test(String(kind)) ? 'configurazione' : 'esito';
}

/**
 * Quante volte una run torna in coda per questo errore. Una sola quando la causa puo' essere della run
 * stessa (un periodo che TradingView rifiuta, o piu' lungo del timeout): ritentarla bloccherebbe la coda.
 */
export function tettoTentativi(kind) {
  return kind === 'report_not_synced' || kind === 'deep_backtest_error' ? 1 : 3;
}

// chrome-remote-interface, il protocollo e connection.js quando la pagina o il collegamento non ci sono piu'.
const TV_CADUTA = /\bCDP\b|WebSocket|ECONNREFUSED|ECONNRESET|socket hang up|No inspectable targets|No TradingView chart target|target (navigated or )?closed|context was destroyed|Cannot find (default execution )?context|Unable to capture screenshot/i;
// La pagina risponde ma si sta ricaricando: l'API del grafico non c'e' ancora.
const TV_IN_CARICAMENTO = /reading '_activeChartWidgetWV'|TradingViewApi is not defined/;

/**
 * Il codice di un'eccezione di collegamento: `platform_unreachable`, `platform_rejected` (un rifiuto nel
 * merito) o `tradingview_unreachable`. null = non e' un guasto di collegamento: un errore dentro la pagina
 * (`JS evaluation error`) resta un errore vero, qualunque parola contenga, salvo se a mancare e' l'API del
 * grafico. Con gli altri messaggi lo dice `guastoPagina` (btPagina.js).
 */
export function codiceGuasto(err) {
  const testo = String(err?.message ?? err);
  const rete = /^(?:GET|POST|PATCH|PUT) \S+ → (?:HTTP (\d+))?/.exec(testo); // forma di pinealgos.js
  if (rete) {
    const http = Number(rete[1]) || 0;
    return http >= 400 && http < 500 && http !== 429 ? 'platform_rejected' : PIATTAFORMA_GIU;
  }
  if (TV_IN_CARICAMENTO.test(testo)) return 'tradingview_unreachable';
  return !/^JS evaluation error/.test(testo) && TV_CADUTA.test(testo) ? 'tradingview_unreachable' : null;
}
