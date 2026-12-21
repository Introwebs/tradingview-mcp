/**
 * Cosa non va nella pagina di TradingView, chiesto dopo un errore: molte letture ingoiano una caduta e
 * tornano vuote, e con l'account in uso altrove ogni calcolo resta appeso. Da li' uscirebbe un motivo falso.
 */
import { evaluate as realEvaluate } from '../connection.js';
import { classeErrore, codiceGuasto } from './btErrori.js';

const CADUTA = { kind: 'tradingview_unreachable', detail: 'TradingView non risponde: la pagina si è ricaricata o chiusa' };
const SESSIONE = {
  kind: 'session_disconnected',
  detail: 'L\'account TradingView è in uso su un altro dispositivo, quindi qui è stato disconnesso. Quando l\'altra persona ha finito premi «Connetti» su TradingView qui, poi riprova',
};

// ⛔ SI LEGGE SOLTANTO ⛔ Premere «Connetti» o chiudere la finestra butterebbe fuori l'altra persona.
// Lo stesso nome di finestra puo' servire a un'offerta: conta anche il testo.
const LEGGI = `
  (function() {
    var d = document.querySelectorAll('[data-dialog-name="gopro"]');
    for (var i = 0; i < d.length; i++) {
      if (d[i].getClientRects().length && /sessione disconnessa|session disconnected/i.test(d[i].textContent || '')) return 'sessione';
    }
    try { return window.TradingViewApi._activeChartWidgetWV.value() ? null : 'grafico'; } catch (e) { return 'grafico'; }
  })()
`;

/** `{ kind, detail }` del guasto, o null: anche quando non si riesce a dirlo. */
export async function guastoPagina({ evaluate = realEvaluate } = {}) {
  try {
    return { sessione: SESSIONE, grafico: CADUTA }[await evaluate(LEGGI)] ?? null;
  } catch (e) {
    return codiceGuasto(e) === 'tradingview_unreachable' ? CADUTA : null;
  }
}

/** Il fermo col motivo vero. Una pagina caduta non sostituisce un guasto di ambiente, che e' piu' preciso, salvo il carico della versione. */
export async function causaVera(fermo, leggi = guastoPagina) {
  if (/^platform_/.test(fermo.kind)) return fermo;
  const g = await leggi().catch(() => null);
  return g && (g.kind === SESSIONE.kind || classeErrore(fermo.kind) !== 'ambiente' || fermo.kind === 'version_not_loaded') ? { ...fermo, ...g } : fermo;
}
