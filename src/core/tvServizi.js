/**
 * Accesso ai servizi interni di TradingView (PageLayoutService, "pine.editor-api", ...) dalla pagina.
 *
 * Gli oggetti servizio vivono nella pagina e non attraversano il CDP: per questo qui non si
 * restituisce il servizio ma il CODICE che lo cerca e ci gira contro. `trovaServizio` lo valuta
 * nella pagina e dice se il servizio c'era; `codiceServizio` e' lo stesso codice, senza valutarlo.
 *
 * Il servizio si cerca da webpack: ogni modulo e' una funzione il cui sorgente si legge. Gli id dei
 * moduli cambiano a ogni rilascio di TradingView, quindi si cerca PER CONTENUTO, mai per id:
 *  - il modulo del descrittore contiene `createServiceDescriptor)("<id>")`;
 *  - il modulo che espone `serviceOrNull(descrittore)` contiene `serviceOrNull:()=>`.
 * La scansione di ~12.700 moduli costa ~100 ms: il risultato si tiene in `window.__paTvServizi` e
 * si rifa' solo se la lettura col valore tenuto non regge piu'.
 */
import { evaluate as realEvaluate } from '../connection.js';

/**
 * Codice (espressione sincrona) che trova il servizio `descrittore` e vi esegue `corpo`.
 * `corpo` e' il testo di una funzione con `svc` come argomento e puo' fare `return`.
 * Esito nella pagina: `{ trovato: false }` oppure `{ trovato: true, valore }`.
 */
export function codiceServizio(descrittore, corpo) {
  return `
  (function() {
    var id = ${JSON.stringify(String(descrittore))};
    var cache = (window.__paTvServizi = window.__paTvServizi || {});
    var q;
    try { window.webpackChunktradingview.push([['pa' + Date.now()], {}, function(r) { q = r; }]); } catch (e) {}
    if (!q || !q.m) return { trovato: false };
    function mod(k) { try { return q(k); } catch (e) { return null; } }
    function sorgente(k) { try { return String(q.m[k]); } catch (e) { return ''; } }
    // Prova la coppia (modulo di serviceOrNull, descrittore): vale se restituisce un servizio.
    function prova(kServ, kDescr) {
      var m = mod(kServ), d = mod(kDescr);
      if (!m || !d || typeof m.serviceOrNull !== 'function') return null;
      var vals = [];
      try { vals = Object.keys(d).map(function(n) { return d[n]; }); } catch (e) {}
      for (var i = 0; i < vals.length; i++) {
        try { var s = m.serviceOrNull(vals[i]); if (s) return s; } catch (e) {}
      }
      return null;
    }
    function cerca() {
      var chiavi = Object.keys(q.m), descr = [], serv = [];
      var a = '("' + id + '")', b = "('" + id + "')";
      for (var i = 0; i < chiavi.length; i++) {
        var src = sorgente(chiavi[i]);
        if (src.indexOf('createServiceDescriptor)' + a) !== -1 || src.indexOf('createServiceDescriptor)' + b) !== -1) descr.push(chiavi[i]);
        if (src.indexOf('serviceOrNull:()=>') !== -1) serv.push(chiavi[i]);
      }
      for (var d = 0; d < descr.length; d++) {
        for (var s = 0; s < serv.length; s++) {
          var svc = prova(serv[s], descr[d]);
          if (svc) { cache[id] = { serv: serv[s], descr: descr[d] }; return svc; }
        }
      }
      return null;
    }
    var svc = cache[id] ? prova(cache[id].serv, cache[id].descr) : null;
    if (!svc) svc = cerca();
    if (!svc) return { trovato: false };
    return { trovato: true, valore: (function(svc) { ${corpo} })(svc) };
  })()
  `;
}

/**
 * Valuta `corpo` contro il servizio `descrittore` nella pagina.
 * @returns {Promise<{trovato: boolean, valore?: any}>} un errore nella pagina vale "non trovato".
 */
export async function trovaServizio(evaluate, descrittore, corpo) {
  try {
    const r = await (evaluate || realEvaluate)(codiceServizio(descrittore, corpo));
    return r && r.trovato ? { trovato: true, valore: r.valore } : { trovato: false };
  } catch {
    return { trovato: false };
  }
}
