/**
 * Dalla pagina di TradingView ai dati della diagnosi: i trade del periodo e le candele.
 *
 * ⛔ SI PROIETTA NELLA PAGINA ⛔ Il report porta anche `marginUsage` (~270k caratteri) e il grafico
 * ha le candele fino a oggi: dalla pagina escono solo i campi che servono e solo le candele fino alla
 * fine del periodo. Quelle dopo sono il periodo riservato, e la diagnosi non lo guarda mai.
 */
import { evaluate as realEvaluate } from '../connection.js';
import { setTimeframe as realSetTimeframe } from './chart.js';
import { minutiDi } from './btDiagnosiControlli.js';

const realSleep = (ms) => new Promise((r) => setTimeout(r, ms));
const GIORNO_MS = 86_400_000;

/** Lo stesso percorso di `readDeepState` (btDeep.js): dalla fiber React del pannello al modello. */
const TROVA_MODELLO = `
  var pan = document.querySelector('[class*="backtesting"]');
  if (!pan) return { found: false, motivo: 'pannello del tester assente' };
  var m = null;
  var cands = [pan].concat([].slice.call(pan.querySelectorAll('div')).slice(0, 60));
  for (var c = 0; c < cands.length && !m; c++) {
    var key = Object.keys(cands[c]).find(function(k) { return k.indexOf('__reactFiber') === 0; });
    var f = key ? cands[c][key] : null;
    for (var lvl = 0; f && lvl < 90 && !m; lvl++, f = f.return) {
      var h = f.memoizedState;
      for (var hi = 0; h && hi < 40 && !m; hi++, h = h.next) {
        var st = h.memoizedState;
        if (st && typeof st === 'object' && st._deepBacktestingManager) m = st;
      }
    }
  }
  if (!m) return { found: false, motivo: 'modello del tester non trovato' };`;

/**
 * I trade chiusi del backtest esteso. In pagina possono esserci i report di piu' configurazioni
 * (visto il 2026-12-15: 5.748 righe accanto a 5.722): si legge solo quello del gestore del backtest
 * esteso, e chi chiama ne controlla l'identita'.
 *
 * @returns `{ found: true, net_open_included, righe }` oppure `{ found: false, motivo }`.
 *   `net_open_included` comprende i trade ancora aperti: e' il numero che mostra il pannello.
 */
export async function leggiTradeDelPeriodo({ evaluate = realEvaluate } = {}) {
  const out = await evaluate(`
    (function() {
      ${TROVA_MODELLO}
      try {
        if (m._isDeepBacktesting !== true) return { found: false, motivo: 'il tester non e\\' in modalita\\' estesa' };
        var g = m._deepBacktestingManager;
        var sd = g._statusDeepBacktesting.value();
        if (!sd || sd.type !== 2) return { found: false, motivo: 'il report del backtest esteso non e\\' pronto' };
        var v = g._reportDataDeepBacktesting.value();
        if (!v || !Array.isArray(v.trades) || !v.performance || !v.performance.all) return { found: false, motivo: 'il report del backtest esteso non ha i trade' };
        var righe = [];
        for (var i = 0; i < v.trades.length; i++) {
          var t = v.trades[i];
          if (t.isOpen || !t.exit) continue;
          righe.push([t.entry.time, t.entry.price, t.entry.id, t.entry.type, t.exit.time, t.exit.price, t.exit.id,
            t.quantity, t.profit.value, t.runup ? t.runup.value : 0, t.drawdown ? t.drawdown.value : 0, t.commission || 0]);
        }
        return { found: true, net_open_included: v.performance.all.totalProfit, righe: righe };
      } catch (e) {
        return { found: false, motivo: 'report illeggibile: ' + e.message };
      }
    })()
  `);
  if (!out || out.found !== true) return { found: false, motivo: out?.motivo || 'risposta vuota dalla pagina' };
  return {
    found: true,
    net_open_included: out.net_open_included,
    righe: out.righe.map(([entry_time, entry_price, entry_id, tipo, exit_time, exit_price, exit_label, qty, pnl, runup, drawdown, commission]) => ({
      entry_time, entry_price, entry_id, side: tipo === 'le' ? 1 : -1, exit_time, exit_price, exit_label, qty, pnl, runup, drawdown, commission,
    })),
  };
}

const SCALA = ['15', '30', '60', '240', 'D'];
const CHIEDI = 5000;
const ATTESA_MS = 2500;
const GIRI_FERMI = 12;
// Il primo giorno di borsa puo' cadere qualche giorno dopo l'inizio del periodo.
const TOLLERANZA_MS = 4 * GIORNO_MS;
// Qualche candela prima dell'inizio: serve all'ATR della prima entrata.
const PRIMA_MS = 60 * GIORNO_MS;

const SERIE = `var chart = window.TradingViewApi._activeChartWidgetWV.value();
      var ms = chart._chartWidget.model().mainSeries(); var b = ms.bars();`;

/**
 * Le candele piu' fini che coprono tutto il periodo, dal timeframe del backtest in su. TradingView ne
 * tiene circa 20.000: a 15 minuti sono un anno, a 1 ora piu' di sei.
 *
 * @param {number} to_ms escluso: esce dalla pagina solo una candela FINITA entro li'. Una che comincia prima e
 *   finisce dopo porterebbe fuori prezzi del periodo riservato
 * @param {number|null} prima_entrata_ms la prima entrata del backtest: uno strumento nato dopo l'inizio del periodo
 *   (MES, maggio 2019) non avra' mai candele dal primo giorno, e bastano quelle che coprono i trade
 * @returns `{ candele, timeframe, from, to, copre }` (from/to in ms, null senza candele). `copre` e'
 *   false quando nemmeno il timeframe piu' lungo arriva all'inizio o alla prima entrata: allora e' quello con piu' storia.
 */
export async function leggiCandele({ evaluate = realEvaluate, setTimeframe = realSetTimeframe, sleep = realSleep, backtest_tf, from_ms, to_ms, prima_entrata_ms = null }) {
  const base = minutiDi(backtest_tf);
  const scala = [String(backtest_tf), ...SCALA.filter((tf) => minutiDi(tf) > base)];

  const stato = () => evaluate(`(function() {
      ${SERIE}
      var n = b.size(); var v = n ? b.valueAt(b.firstIndex()) : null;
      var altre = true; try { altre = ms.requestMoreDataAvailable(); } catch (e) {}
      // La distanza minima fra le ultime candele: subito dopo un cambio di timeframe il grafico puo'
      // dichiarare quello nuovo con in pancia ancora le candele di prima, piu' strette.
      var passo = null;
      for (var i = Math.max(b.firstIndex(), b.lastIndex() - 50); n && i < b.lastIndex(); i++) {
        var x = b.valueAt(i), y = b.valueAt(i + 1);
        if (x && y && (passo === null || y[0] - x[0] < passo)) passo = y[0] - x[0];
      }
      return { tf: String(chart.resolution()), passo: passo, n: n, prima: v ? v[0] : null, carica: ms.isLoading(), altre: altre };
    })()`);
  const copreDa = (s) => s.prima !== null
    && (s.prima * 1000 <= from_ms + TOLLERANZA_MS || (prima_entrata_ms !== null && s.prima * 1000 <= prima_entrata_ms));

  async function carica(tf) {
    await setTimeframe({ timeframe: tf });
    let fermi = 0;
    let prima = -1;
    for (;;) {
      const s = await stato();
      const pronto = s && minutiDi(s.tf) === minutiDi(tf) && !(s.passo !== null && s.passo < minutiDi(tf) * 60 * 0.9) && s.n > 0 && !s.carica;
      if (pronto && (copreDa(s) || !s.altre)) return s;
      fermi = pronto && s.n !== prima ? 0 : fermi + 1;
      if (fermi >= GIRI_FERMI) return pronto ? s : { prima: null };
      if (pronto) {
        prima = s.n;
        await evaluate(`(function() { ${SERIE} ms.requestMoreData(${CHIEDI}); return true; })()`);
      }
      await sleep(ATTESA_MS);
    }
  }

  async function leggi(tf, copre) {
    const out = await evaluate(`(function() {
      ${SERIE}
      var o = [];
      for (var i = b.firstIndex(); i <= b.lastIndex(); i++) {
        var v = b.valueAt(i);
        if (v && v[0] >= ${(from_ms - PRIMA_MS) / 1000} && v[0] + ${minutiDi(tf) * 60} <= ${to_ms / 1000}) o.push([v[0], v[1], v[2], v[3], v[4]]);
      }
      return { candele: o };
    })()`);
    const candele = out?.candele ?? [];
    return { candele, timeframe: tf, from: candele.length ? candele[0][0] * 1000 : null, to: candele.length ? candele.at(-1)[0] * 1000 : null, copre };
  }

  let migliore = null;
  for (const tf of scala) {
    const s = await carica(tf);
    if (copreDa(s)) return leggi(tf, true);
    if (s.prima !== null && (migliore === null || s.prima < migliore.prima)) migliore = { tf, prima: s.prima };
  }
  if (migliore === null) return { candele: [], timeframe: null, from: null, to: null, copre: false };
  if (migliore.tf !== scala.at(-1)) await carica(migliore.tf);
  return leggi(migliore.tf, false);
}
