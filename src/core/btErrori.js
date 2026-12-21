/**
 * Di chi e' la colpa quando una misura non arriva in fondo.
 *
 * `ambiente`: TradingView non ha fatto quello che gli si chiedeva; la stessa run, piu' tardi, puo'
 * riuscire, quindi non va consumata. `configurazione`: finche' non cambia la richiesta o la strategia
 * fallira' sempre. `esito`: tutto il resto (zero trade, errori imprevisti).
 *
 * L'elenco `ambiente` e i tetti sono gli stessi della piattaforma (app/Support/EnvironmentErrors.php),
 * che copre gli operatori con un MCP vecchio: si cambiano insieme.
 */
const AMBIENTE = new Set([
  'period_not_applied', 'panel_not_open', 'window_hidden', 'symbol_not_applied',
  'timeframe_not_applied', 'report_not_synced', 'stale_metrics', 'deep_backtest_error',
]);

// Ambiente anche questi, ma non sono mai il motivo di una run: capitano prima che parta, e resta in coda.
const IRRAGGIUNGIBILE = new Set(['tradingview_unreachable', 'platform_unreachable']);

const CONFIGURAZIONE = /^(unknown_input|version_mismatch|inputs_not_applied|readback_mismatch|study_runtime_error|commission_\w+|strategy_\w+)$/;

/** @returns {'ambiente'|'configurazione'|'esito'} */
export function classeErrore(kind) {
  if (AMBIENTE.has(kind) || IRRAGGIUNGIBILE.has(kind)) return 'ambiente';
  return CONFIGURAZIONE.test(String(kind)) ? 'configurazione' : 'esito';
}

/**
 * Quante volte una run torna in coda per questo errore. Una sola quando la causa puo' essere della run
 * stessa (un periodo che TradingView rifiuta, o piu' lungo del timeout): ritentarla bloccherebbe la coda.
 */
export function tettoTentativi(kind) {
  return kind === 'report_not_synced' || kind === 'deep_backtest_error' ? 1 : 3;
}
