/**
 * Il controllo "Periodo di test" dello Strategy Tester (il Backtester esteso).
 *
 * PERCHE' ESISTE QUESTO FILE. La matrice di run di Pine Algos ha un asse "periodo", e fino al
 * 2026-08-11 bt_grind lo IGNORAVA: applicava solo gli input, leggeva quello che il tester aveva
 * davanti, e scriveva nel database il periodo *richiesto dalla run* come se l'avesse imposto.
 * Dieci run con dieci periodi diversi hanno prodotto dieci volte lo stesso identico backtest,
 * ognuno etichettato con un periodo che non gli apparteneva.
 *
 * TRE FATTI MISURATI DAL VIVO (2026-08-11), tutti controintuitivi:
 *
 *  1. Le voci del menu NON rispondono a `.click()` del DOM. L'etichetta del pulsante cambia --
 *     quindi sembra riuscito -- ma il ricalcolo non parte e le metriche restano quelle di prima.
 *     Servono eventi mouse VERI (CDP Input.dispatchMouseEvent), cioe' `mouseClick`. Aprire il menu
 *     invece funziona anche col click del DOM.
 *  2. I preset coprono solo 7/30/90/365 giorni, storico completo e intervallo grafico. Qualunque
 *     altro periodo passa dalla voce del range personalizzato ("Intervallo date personalizzato",
 *     dal 2026-11-15 "Range date personalizzato"), che accetta due campi
 *     `input[placeholder="YYYY-MM-DD"]` in ISO -- nessuna data localizzata da comporre, per
 *     fortuna. Il pulsante di conferma e' `[data-name="submit-button"]`.
 *  3. L'etichetta del pulsante, invece, e' localizzata: "4 ago 2026 - 11 ago 2026". E' l'unica
 *     fonte del range REALMENTE applicato, quindi va parsata (mesi italiani) e registrata al posto
 *     di quello richiesto -- regola gia' scritta in api.md e che bt_grind violava.
 */
import { evaluate as realEvaluate } from '../connection.js';
import { mouseClick as realMouseClick } from './ui.js';
import { leggiStatoTester } from './btPanel.js';

/**
 * Le voci del menu del periodo di test (fallback a testo: la voce personalizzata si cerca PRIMA per
 * `data-qa-id="custom-date-range-item"`, che non dipende dalla lingua). Il range personalizzato si
 * riconosce da "personalizzat" e NON dal testo intero: TradingView ha gia' rinominato la voce una
 * volta ("Intervallo date personalizzato" -> "Range date personalizzato", visto dal vivo il
 * 2026-11-15) e il filtro a testo esatto la scartava, fermando il grind con period_not_applied.
 * Le voci inglesi ("Last N days", "Entire history", "Custom date range", "Chart range") sono gli
 * equivalenti noti e NON sono verificate dal vivo: TradingView in inglese non e' stato letto.
 */
export const VOCE_MENU_PERIODO = /^(Ultimi \d+ giorni|Storico completo|.{0,30}personalizzat.{0,10}|Intervallo grafico.*|Last \d+ days|Entire history|Custom date range|Chart range.*)$/i;

const MESI = {
  gen: 1, feb: 2, mar: 3, apr: 4, mag: 5, giu: 6, lug: 7, ago: 8, set: 9, ott: 10, nov: 11, dic: 12,
  jan: 1, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, dec: 12,
};

function isoData(anno, meseTesto, giorno) {
  const mese = MESI[String(meseTesto).slice(0, 3).toLowerCase()];
  if (!mese) return null;
  return `${anno}-${String(mese).padStart(2, '0')}-${String(Number(giorno)).padStart(2, '0')}`;
}

/** "4 ago 2026", "4 Aug 2026" o "Aug 4, 2026" -> "2026-08-04". null se non riconosciuto. */
export function parseData(s) {
  const t = String(s || '');
  const m = /(\d{1,2})\s+([a-z]{3})[a-z.]*\s+(\d{4})/i.exec(t);
  if (m) return isoData(m[3], m[2], m[1]);
  const e = /([a-z]{3})[a-z.]*\s+(\d{1,2}),?\s+(\d{4})/i.exec(t);
  return e ? isoData(e[3], e[1], e[2]) : null;
}

/** Nome storico di `parseData`, ancora usato altrove. */
export const parseDataItaliana = parseData;

/** "4 ago 2026 — 11 ago 2026Esteso" -> {from, to}. Regge sia l'em-dash sia il trattino. */
export function parseEtichettaPeriodo(label) {
  const testo = String(label || '').replace(/Esteso/gi, '').trim();
  const parti = testo.split(/[—–-]/).map((x) => x.trim()).filter(Boolean);
  if (parti.length < 2) return { from: null, to: null, label: testo };
  return { from: parseData(parti[0]), to: parseData(parti[parti.length - 1]), label: testo };
}

/**
 * L'etichetta del pulsante "Periodo di test" somiglia a un periodo?
 *
 * ⚠️ NON cercare il badge "Esteso" ⚠️ La prima stesura identificava il pulsante con /Esteso/i.
 * Quel badge e' CONDIZIONALE: compare solo quando il Backtester esteso e' attivo. Verificato dal
 * vivo il 2026-08-11 su OANDA:EURUSD dopo un riavvio di TradingView — pulsante presente e
 * funzionante, etichetta "3 mag 2026 — 11 ago 2026", badge assente. Risultato: pulsante non
 * trovato, e il grind si fermava su venti run senza eseguirne una.
 *
 * Si riconosce invece dal CONTENUTO, che e' quello che il pulsante ha sempre: un range di date,
 * oppure uno dei preset del menu. Esportata perche' e' testabile solo cosi': dentro `BTN_JS` viene
 * iniettata la stessa identica funzione (via `String`), quindi non esistono due copie da tenere
 * allineate. Deve restare autonoma (niente riferimenti esterni). Le forme inglesi
 * ("Aug 17, 2026", "17 Aug 2026", "Entire history") non sono verificate dal vivo.
 */
export function etichettaSembraPeriodo(t) {
  if (!t) return false;
  const s = String(t).trim();
  if (s.length > 80) return false;
  // "3 mag 2026 — 11 ago 2026", con o senza badge appiccicato in coda.
  if (/\d{1,2}\s+[a-z]{3}[a-z.]*\s+\d{4}/i.test(s)) return true;
  // "Aug 17, 2026 — Dec 18, 2026" (TradingView in inglese).
  if (/[a-z]{3}[a-z.]*\s+\d{1,2},?\s+\d{4}/i.test(s)) return true;
  // I preset: "Intervallo grafico disponibile", "Storico completo", "Ultimi 30 giorni" e gli inglesi.
  return /^(Intervallo grafico|Storico completo|Ultimi \d+ giorni|Chart range|Entire history|Last \d+ days)/i.test(s.replace(/Esteso/ig, '').trim());
}

/**
 * JS iniettato: trova il pulsante del periodo di test. Ordine degli appigli: `data-qa-id`, poi
 * `aria-label`, poi il testo. Sotto ~500 px di tester (editor Pine di fianco) il pulsante perde il
 * testo visibile ma `data-qa-id` e `aria-label` restano; l'aria-label non ha il badge "Esteso".
 */
const BTN_JS = `
  ${String(etichettaSembraPeriodo)}
  function _paPeriodLabel(b) {
    var a = (b.getAttribute('aria-label') || '').trim();
    if (a && etichettaSembraPeriodo(a)) return a;
    return (b.textContent || '').trim();
  }
  function _paPeriodBtn() {
    var diretto = document.querySelector('[data-qa-id="date-range-menu"]');
    if (diretto) return diretto;
    // Ancorato al pannello: fuori di li' un'altra etichetta con una data non c'entra nulla.
    var scope = document.querySelector('[class*="backtesting"]') || document;
    var bs = scope.querySelectorAll('button');
    for (var i = 0; i < bs.length; i++) {
      if (etichettaSembraPeriodo(_paPeriodLabel(bs[i]))) return bs[i];
    }
    return null;
  }
`;

/** L'etichetta corrente del pulsante, cioe' il periodo realmente in vigore. */
export async function readTestPeriod({ evaluate = realEvaluate } = {}) {
  const label = await evaluate(`
    (function() {
      ${BTN_JS}
      var b = _paPeriodBtn();
      return b ? _paPeriodLabel(b) : null;
    })()
  `);
  if (!label) return { label: null, from: null, to: null };
  return parseEtichettaPeriodo(label);
}

/**
 * Aspetta che il pulsante del periodo compaia (fino a `timeoutMs`). Serve a chi lo usa subito dopo
 * aver aperto il pannello: il tester si ridisegna e per qualche istante il pulsante non c'e'. La
 * lettura singola `readTestPeriod` resta veloce e non aspetta.
 *
 * @returns {Promise<{trovato: boolean, label: string|null, larghezza: number}>} `larghezza` e' quella
 *   del tester all'ultima lettura: a 0 il pannello e' coperto dall'editor.
 */
export async function attendiPulsantePeriodo({
  evaluate = realEvaluate, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), timeoutMs = 8000,
} = {}) {
  const passo = 250;
  let atteso = 0;
  let ultima = { trovato: false, label: null, larghezza: 0 };
  for (;;) {
    const r = await evaluate(`
      (function() {
        ${BTN_JS}
        var b = _paPeriodBtn();
        var tester = document.querySelector('[class*="backtesting"]');
        return { trovato: !!b, label: b ? _paPeriodLabel(b) : null, larghezza: tester ? tester.offsetWidth : 0 };
      })()
    `);
    ultima = { trovato: !!r?.trovato, label: r?.label ?? null, larghezza: Number(r?.larghezza) || 0 };
    if (ultima.trovato || atteso >= timeoutMs) return ultima;
    await sleep(passo);
    atteso += passo;
  }
}

/**
 * Apre il menu e misura la posizione delle voci. Le coordinate si misurano SEMPRE a runtime:
 * dipendono dal layout del pannello (massimizzato o no) e l'operatore, usando coordinate fisse
 * copiate da una sessione precedente, ha gia' cliccato la voce sbagliata.
 */
export async function openTestPeriodMenu({ evaluate = realEvaluate } = {}) {
  const out = await evaluate(`
    (function() {
      ${BTN_JS}
      var b = _paPeriodBtn();
      // Bottone assente = pannello chiuso/minimizzato, NON menu senza la voce giusta. Distinguerli
      // e' l'unica ragione per cui questa funzione non torna piu' un array secco: il 2026-08-11 il
      // grind si e' fermato due volte su "voce non trovata" mentre la voce c'era eccome, e il vero
      // problema era il pannello che ensureTesterPanel aveva appena richiuso da solo.
      if (!b) return { bottoneTrovato: false, voci: [] };
      // Menu gia' aperto: un secondo click lo CHIUDEREBBE (e le voci sparirebbero). aria-expanded e' affidabile.
      if (b.getAttribute('aria-expanded') !== 'true') b.click();
      var out = [];
      // La voce del range personalizzato per data-qa-id: non dipende dalla lingua.
      var cu = document.querySelector('[data-qa-id="custom-date-range-item"]');
      if (cu) {
        var cr = cu.getBoundingClientRect();
        out.push({ testo: (cu.textContent || '').trim(), custom: true, x: Math.round(cr.x + cr.width / 2), y: Math.round(cr.y + cr.height / 2) });
      }
      var all = document.querySelectorAll('div[class*="title-"]');
      for (var i = 0; i < all.length; i++) {
        var t = (all[i].textContent || '').trim();
        if (!(${String(VOCE_MENU_PERIODO)}).test(t)) continue;
        if (cu && /personalizzat|custom date/i.test(t)) continue; // gia' presa per data-qa-id
        var node = all[i];
        for (var up = 0; up < 4 && node; up++) {
          var rr = node.getBoundingClientRect();
          if (rr.width > 150) break;
          node = node.parentElement;
        }
        var r = (node || all[i]).getBoundingClientRect();
        out.push({ testo: t, x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) });
      }
      return { bottoneTrovato: true, voci: out };
    })()
  `);
  if (Array.isArray(out)) return { bottoneTrovato: true, voci: out }; // compat con stub vecchi
  return { bottoneTrovato: !!out?.bottoneTrovato, voci: Array.isArray(out?.voci) ? out.voci : [] };
}

/**
 * JS iniettato che chiude il menu e la finestra delle date (misurato dal vivo, 2026-12-21):
 *  - il menu NON si chiude con Escape (nemmeno reale per l'evento sintetico): si chiude cliccando di
 *    nuovo il pulsante quando aria-expanded e' "true". Lasciarlo aperto fa fare il toggle al click
 *    successivo, che lo chiude e lo lascia vuoto;
 *  - la finestra delle date e' un `[role="dialog"]` e Escape non la chiude: si preme il SUO pulsante
 *    `[data-qa-id="close"]`, cercato solo dentro il dialog piu' vicino che contiene i campi data
 *    (mai un "close" di un'altra finestra).
 */
const CHIUDI_MENU_JS = `
  var mb = document.querySelector('[data-qa-id="date-range-menu"]');
  if (mb && mb.getAttribute('aria-expanded') === 'true') mb.click();
`;
const CHIUDI_DIALOG_JS = `
  var campi = document.querySelectorAll('input[placeholder="YYYY-MM-DD"]');
  if (campi.length) {
    var dlg = campi[0].parentElement;
    while (dlg && dlg.getAttribute('role') !== 'dialog') dlg = dlg.parentElement;
    var cx = dlg && dlg.querySelector('[data-qa-id="close"]');
    if (cx) cx.click();
  }
`;

/** Chiude il menu del periodo se e' rimasto aperto. */
export async function closeTestPeriodMenu({ evaluate = realEvaluate } = {}) {
  await evaluate(`
    (function() {
      try { ${CHIUDI_MENU_JS} } catch (e) {}
      return true;
    })()
  `);
}

/**
 * Chiude la finestra delle date e il menu del periodo, se sono rimasti aperti. Si chiama a OGNI
 * uscita di `setCustomPeriod`: con il periodo richiesto uguale all'attivo la finestra restava
 * aperta, e un overlay aperto sporca la run dopo.
 */
export async function chiudiPopupPeriodo({ evaluate = realEvaluate } = {}) {
  await evaluate(`
    (function() {
      try { ${CHIUDI_DIALOG_JS} } catch (e) {}
      try { ${CHIUDI_MENU_JS} } catch (e) {}
      return true;
    })()
  `);
}

/**
 * Imposta un periodo arbitrario via "Intervallo date personalizzato".
 *
 * @param {string} from  data ISO YYYY-MM-DD
 * @param {string} to    data ISO YYYY-MM-DD
 * @returns {Promise<{applied: boolean, label: string|null, from: string|null, to: string|null, error?: string}>}
 *          `from`/`to` di ritorno sono quelli che TradingView ha REALMENTE applicato, riletti
 *          dall'etichetta -- non quelli richiesti. Se non coincidono, e' il chiamante a decidere.
 *          Se il periodo richiesto e' gia' quello attivo non si tocca niente: stessa forma di un successo.
 */
export async function setCustomPeriod(from, to, {
  evaluate = realEvaluate, mouseClick = realMouseClick, sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
} = {}) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(from)) || !/^\d{4}-\d{2}-\d{2}$/.test(String(to))) {
    return { applied: false, label: null, from: null, to: null, error: `date non ISO: ${from} / ${to}` };
  }
  try {
    return await impostaPeriodo(from, to, { evaluate, mouseClick, sleep });
  } finally {
    // Qualunque uscita (successo, errore, eccezione): niente menu ne' finestra aperti.
    try { await chiudiPopupPeriodo({ evaluate }); } catch { /* il risultato vero non si perde per questo */ }
  }
}

async function impostaPeriodo(from, to, { evaluate, mouseClick, sleep }) {
  const att = await attendiPulsantePeriodo({ evaluate, sleep });
  if (!att.trovato) return erroreSenzaPulsante({ evaluate, larghezza: att.larghezza });

  // Gia' quello giusto: riaprire il menu lascerebbe la finestra delle date aperta e non serve.
  const attuale = parseEtichettaPeriodo(att.label);
  if (attuale.from === from && attuale.to === to) {
    return { applied: true, label: attuale.label, from: attuale.from, to: attuale.to };
  }

  const { bottoneTrovato, voci } = await openTestPeriodMenu({ evaluate });
  if (!bottoneTrovato) return erroreSenzaPulsante({ evaluate, larghezza: att.larghezza });
  const custom = voci.find((v) => v.custom) || voci.find((v) => /personalizzat|custom date/i.test(v.testo));
  if (!custom) {
    const elenco = voci.length ? voci.map((v) => v.testo).join(' | ') : '(menu vuoto)';
    return {
      applied: false, label: null, from: null, to: null,
      error: `voce del range personalizzato non trovata nel menu del periodo di test. Voci lette: ${elenco}`,
    };
  }

  // Click VERO: col .click() del DOM il dialog non si apre.
  await mouseClick({ x: custom.x, y: custom.y });
  await sleep(600);

  const riempito = await evaluate(`
    (function() {
      var ins = document.querySelectorAll('input[placeholder="YYYY-MM-DD"]');
      if (ins.length < 2) return { ok: false, campi: ins.length };
      // I campi sono controllati da React: assegnare .value non fa scattare gli handler.
      // Va usato il setter nativo del prototype e poi emesso l'evento input.
      var setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      function put(el, v) {
        el.focus();
        setter.call(el, v);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      }
      put(ins[0], ${JSON.stringify(from)});
      put(ins[1], ${JSON.stringify(to)});
      var btn = document.querySelector('[data-name="submit-button"]');
      if (!btn) return { ok: false, campi: ins.length, submit: false };
      var r = btn.getBoundingClientRect();
      return { ok: true, valori: [ins[0].value, ins[1].value],
               submit: { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), disabled: !!btn.disabled } };
    })()
  `);

  if (!riempito || !riempito.ok || !riempito.submit) {
    return { applied: false, label: null, from: null, to: null, error: `dialog delle date non compilabile (campi: ${riempito?.campi ?? 0})` };
  }
  if (riempito.valori[0] !== from || riempito.valori[1] !== to) {
    return { applied: false, label: null, from: null, to: null, error: `i campi data non hanno accettato i valori: ${riempito.valori.join(' / ')}` };
  }

  await mouseClick({ x: riempito.submit.x, y: riempito.submit.y });
  await sleep(800);

  const letto = await readTestPeriod({ evaluate });
  return {
    applied: letto.from === from && letto.to === to,
    label: letto.label, from: letto.from, to: letto.to,
  };
}

/** Pulsante assente anche dopo l'attesa: dice larghezza e modo del pannello, e come rimediare. */
async function erroreSenzaPulsante({ evaluate, larghezza }) {
  let stato = null;
  try { stato = await leggiStatoTester({ evaluate }); } catch { /* il messaggio si da' lo stesso */ }
  const px = stato?.larghezza || larghezza || 0;
  const modo = stato?.mode ?? 'sconosciuto';
  return {
    applied: false, label: null, from: null, to: null, retryable: true,
    error: `pulsante del periodo di test non presente: il pannello Strategy Tester e' chiuso, minimizzato o coperto `
      + `(larghezza ${px} px, modo ${modo}). Riapri il pannello Strategy Tester o allarga la finestra di TradingView.`,
  };
}
