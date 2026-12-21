/**
 * Prepara TradingView prima di una misura: finestra in primo piano, editor Pine chiuso se si puo',
 * pannello del tester aperto e montato.
 *
 * Perche': con la finestra nascosta TradingView smette di ridisegnare e il report non arriva; con
 * l'editor Pine aperto il tester resta stretto o coperto e il pulsante del periodo sparisce. Le
 * misure fallivano con motivi che puntavano altrove.
 *
 * Ordine: finestra visibile -> editor chiuso (solo se pulito) -> pannello del tester -> attesa che
 * il suo contenuto sia montato. Ogni passo che dipende da TradingView e' opzionale: senza `evaluate`
 * resta solo il pannello (i test e i chiamanti con il pannello iniettato).
 */
import { evaluate as realEvaluate, getClient } from '../connection.js';
import { ensureTesterPanel as realEnsureTesterPanel } from './btPanel.js';
import { attendiPulsantePeriodo } from './btPeriod.js';
import { FIND_DIRTY } from './pine.js';
import { trovaServizio } from './tvServizi.js';

const dormi = (ms) => new Promise((r) => setTimeout(r, ms));

const LEGGI_STATO = `
  (function() {
    return {
      nascosta: !!document.hidden,
      editor: !!document.querySelector('.monaco-editor'),
      sporco: ${FIND_DIRTY},
    };
  })()
`;

const EDITOR_APERTO = `!!document.querySelector('.monaco-editor')`;

/**
 * @param {object} p
 * @param {{Page?: {bringToFront: Function}}} [p.client]  per portare in primo piano la finestra
 * @param {Function} [p.evaluate]                          senza, si salta tutto tranne il pannello
 * @param {Function} p.ensureTesterPanel
 * @param {Function} [p.sleep]
 * @returns {Promise<{ok: true, nota?: string} | {ok: false, error: {kind: string, detail: string}}>}
 *   `nota`: frase in italiano per l'avanzamento (es. editor lasciato aperto perche' modificato).
 */
export async function preparaTradingView({ client, evaluate, ensureTesterPanel, sleep = dormi }) {
  let nota;

  if (evaluate) {
    let stato = await evaluate(LEGGI_STATO).catch(() => null);

    // Finestra nascosta: bringToFront solo in questo caso, mai a rubare il fuoco se e' gia' visibile.
    if (stato?.nascosta) {
      try { await client?.Page?.bringToFront?.(); } catch { /* si rilegge comunque */ }
      await sleep(400);
      stato = await evaluate(LEGGI_STATO).catch(() => null);
      if (stato?.nascosta) {
        return { ok: false, error: { kind: 'window_hidden', detail: 'La finestra di TradingView è ridotta a icona o coperta, e così non ridisegna i grafici. Portala in primo piano e rilancia.' } };
      }
    }

    // Editor Pine aperto: restringe o copre il tester. Si chiude solo se si sa che non perde nulla.
    if (stato?.editor) {
      if (stato.sporco === false) {
        const r = await trovaServizio(evaluate, 'PageLayoutService', `svc.closeSidePanel('pine'); return true;`);
        if (r.trovato) {
          for (let i = 0; i < 10; i++) {
            await sleep(250);
            if (!(await evaluate(EDITOR_APERTO).catch(() => true))) break;
          }
        }
        // Servizio non trovato: si prosegue, il periodo regge anche con il tester stretto.
      } else {
        nota = stato.sporco === true
          ? 'L\'editor Pine ha modifiche non salvate: non lo chiudo e procedo con il pannello più stretto.'
          : 'Non so se l\'editor Pine ha modifiche non salvate: non lo chiudo e procedo con il pannello più stretto.';
      }
    }
  }

  const pannello = await ensureTesterPanel();
  if (!pannello?.ok) {
    return { ok: false, error: { kind: 'panel_not_open', detail: pannello?.error || 'pannello Strategy Tester non pronto' } };
  }

  // Il modello del pannello risponde dopo 250 ms ma il contenuto puo' non esserci ancora: senza
  // questa attesa il primo riferimento letto subito dopo e' illeggibile. Se non compare si procede.
  if (evaluate) {
    try { await attendiPulsantePeriodo({ evaluate, sleep, timeoutMs: 4000 }); } catch { /* nessun nuovo errore */ }
  }

  return nota ? { ok: true, nota } : { ok: true };
}

/**
 * La preparazione che gli strumenti usano di default. Il pannello e' sempre quello iniettato nelle
 * dipendenze; i passi su finestra ed editor si fanno solo col pannello vero, cosi' i test che
 * iniettano un pannello finto non toccano mai TradingView.
 */
export function preparaPerDefault(ensureTesterPanel) {
  if (ensureTesterPanel !== realEnsureTesterPanel) return () => preparaTradingView({ ensureTesterPanel });
  return () => preparaTradingView({
    evaluate: realEvaluate,
    client: { Page: { bringToFront: async () => (await getClient()).Page.bringToFront() } },
    ensureTesterPanel,
  });
}

/** L'errore col `kind` leggibile da chi chiama (grind e fase lanciano, non restituiscono). */
export function erroreDiPreparazione(error, messaggio) {
  const e = new Error(messaggio);
  e.kind = error.kind;
  return e;
}
