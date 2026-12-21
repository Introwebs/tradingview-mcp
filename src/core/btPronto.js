/**
 * Prepara TradingView prima di una misura: finestra in primo piano, editor Pine chiuso se si puo',
 * pannello del tester aperto e montato.
 *
 * Perche': con l'editor Pine aperto il tester resta stretto o coperto e il pulsante del periodo
 * sparisce; con la finestra nascosta TradingView ridisegna poco. Ma `document.hidden` non e' un
 * segnale affidabile (provato dal vivo: a finestra ridotta a icona resta falso e una bt_apply
 * completa riesce lo stesso; altrove resta vero con la finestra davanti), quindi da solo non
 * ferma la misura: `window_hidden` solo se la pagina e' ancora nascosta E il pannello non si apre.
 *
 * Ordine: account in uso altrove -> ci si ferma senza toccare niente; finestra "salvare lo script?" rimasta aperta annullata -> finestra visibile -> editor chiuso (solo se pulito) -> pannello del tester -> attesa che
 * il suo contenuto sia montato. Ogni passo che dipende da TradingView e' opzionale: senza `evaluate`
 * resta solo il pannello (i test e i chiamanti con il pannello iniettato).
 */
import { evaluate as realEvaluate, getClient } from '../connection.js';
import { ensureTesterPanel as realEnsureTesterPanel } from './btPanel.js';
import { attendiPulsantePeriodo } from './btPeriod.js';
import { FIND_MODIFICHE, chiudiFinestraRimasta } from './pine.js';
import { trovaServizio } from './tvServizi.js';
import { guastoPagina } from './btPagina.js';

const dormi = (ms) => new Promise((r) => setTimeout(r, ms));

// Solo l'editor Pine VISIBILE: TradingView tiene istanze Monaco fantasma 0x0 (vedi FIND_MONACO).
export const EDITOR_VISIBILE = `
  (function() {
    var c = document.querySelectorAll('.monaco-editor.pine-editor-monaco');
    for (var i = 0; i < c.length; i++) {
      if (c[i].offsetParent && c[i].offsetWidth > 0 && c[i].offsetHeight > 0) return true;
    }
    return false;
  })()
`;

const LEGGI_STATO = `
  (function() {
    return {
      nascosta: !!document.hidden,
      editor: ${EDITOR_VISIBILE},
      sporco: ${FIND_MODIFICHE},
    };
  })()
`;

const NOTA_FINESTRA = 'La finestra di TradingView risulta nascosta: provo a misurare lo stesso. Se i numeri non arrivano, portala in primo piano.';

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
  const note = [];
  let ancoraNascosta = false;

  if (evaluate) {
    const guasto = await guastoPagina({ evaluate });
    if (guasto?.kind === 'session_disconnected') return { ok: false, error: guasto };

    // Una domanda di TradingView rimasta aperta coprirebbe il tester. Se non si chiude si prosegue, con una nota.
    const occupata = await chiudiFinestraRimasta({ evaluate, sleep }).catch(() => null);
    if (occupata) note.push(occupata);

    let stato = await evaluate(LEGGI_STATO).catch(() => null);

    // Finestra nascosta: bringToFront solo in questo caso, mai a rubare il fuoco se e' gia' visibile.
    // Poi si attende fino a ~2 s che la pagina torni visibile; se non torna si prosegue lo stesso.
    if (stato?.nascosta) {
      try { await client?.Page?.bringToFront?.(); } catch { /* si rilegge comunque */ }
      for (let i = 0; i < 8; i++) {
        await sleep(250);
        stato = await evaluate(LEGGI_STATO).catch(() => null);
        if (!stato?.nascosta) break;
      }
      ancoraNascosta = !!stato?.nascosta;
    }

    // Editor Pine aperto: restringe o copre il tester. Si chiude solo se si sa che non perde nulla.
    if (stato?.editor) {
      if (stato.sporco === false) {
        const r = await trovaServizio(evaluate, 'PageLayoutService', `svc.closeSidePanel('pine'); return true;`);
        if (r.trovato) {
          for (let i = 0; i < 10; i++) {
            await sleep(250);
            if (!(await evaluate(EDITOR_VISIBILE).catch(() => true))) break;
          }
        }
        // Servizio non trovato: si prosegue, il periodo regge anche con il tester stretto.
      } else {
        note.push(stato.sporco === true
          ? 'L\'editor Pine ha modifiche non salvate: non lo chiudo e procedo con il pannello più stretto.'
          : 'Non so se l\'editor Pine ha modifiche non salvate: non lo chiudo e procedo con il pannello più stretto.');
      }
    }
  }

  const pannello = await ensureTesterPanel();
  if (!pannello?.ok) {
    if (ancoraNascosta) return { ok: false, error: { kind: 'window_hidden', detail: 'La finestra di TradingView risulta nascosta (ridotta a icona o coperta) e il pannello del Strategy Tester non si apre. Portala in primo piano e rilancia.' } };
    return { ok: false, error: { kind: 'panel_not_open', detail: pannello?.error || 'pannello Strategy Tester non pronto' } };
  }

  // Il modello del pannello risponde dopo 250 ms ma il contenuto puo' non esserci ancora: senza
  // questa attesa il primo riferimento letto subito dopo e' illeggibile. Se non compare si procede.
  if (evaluate) {
    try { await attendiPulsantePeriodo({ evaluate, sleep, timeoutMs: 4000 }); } catch { /* nessun nuovo errore */ }
  }

  if (ancoraNascosta) note.unshift(NOTA_FINESTRA);
  return note.length ? { ok: true, nota: note.join(' ') } : { ok: true };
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
