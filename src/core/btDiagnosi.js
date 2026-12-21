/**
 * `bt_diagnose`: riproduce un backtest della piattaforma, controlla che sia proprio lui, legge trade
 * e candele, calcola i controlli e deposita le misure sull'Analisi.
 *
 * Tutto quello che si puo' sbagliare in silenzio si ferma con un codice: diagnosticare i trade di
 * un'altra configurazione darebbe una causa plausibile e falsa. Sola lettura del codice: qui non si
 * compila, non si salva e non si cambia nessuno script.
 */
import { evaluate as realEvaluate } from '../connection.js';
import { setTimeframe as realSetTimeframe } from './chart.js';
import { applyBacktest as realApplyBacktest } from './btApply.js';
import { leggiTradeDelPeriodo, leggiCandele } from './btDiagnosiDati.js';
import { costruisciPosizioni } from './btDiagnosiPosizioni.js';
import { calcolaDiagnosi, minutiDi } from './btDiagnosiControlli.js';

const realSleep = (ms) => new Promise((r) => setTimeout(r, ms));
const GIORNO_MS = 86_400_000;
const fail = (kind, detail) => ({ ok: false, error: { kind, detail } });
const giorno = (ms) => (ms === null ? null : new Date(ms).toISOString().slice(0, 10));
const mezzanotte = (iso) => Date.parse(`${String(iso).slice(0, 10)}T00:00:00Z`);

export async function diagnostica({ analysis_id, backtest_id, command_id = null }, deps = {}) {
  const { api, applyBacktest = realApplyBacktest, evaluate = realEvaluate, setTimeframe = realSetTimeframe, sleep = realSleep } = deps;
  const nota = (m) => api.progress(command_id, m);

  await nota(`Riproduco il backtest #${backtest_id} su TradingView`);
  const applicato = await applyBacktest({ backtest_id, command_id }, { api });
  // Se la replica ha cambiato la versione sul grafico, lo dice anche la diagnosi.
  const versione = {
    ...(applicato.version_loaded && { version_loaded: applicato.version_loaded }),
    ...(applicato.version_warning && { version_warning: applicato.version_warning }),
  };
  if (!applicato.ok) return { ok: false, error: applicato.error, ...versione };

  const bt = await api.getBacktest(backtest_id);
  const tf = String(bt.timeframe);
  const from = String(bt.period_start).slice(0, 10);
  const to = String(bt.period_end).slice(0, 10);
  // Estremo escluso: l'ultimo giorno del periodo e' compreso, quello dopo e' gia' fuori.
  const period = { from_ms: mezzanotte(from), to_ms: mezzanotte(to) + GIORNO_MS };

  const report = await leggiTradeDelPeriodo({ evaluate });
  if (!report.found) return fail('report_unreadable', `I trade del backtest non si leggono da TradingView: ${report.motivo}.`);

  // ⛔ E' DAVVERO LUI? ⛔ In memoria possono esserci i report di altre configurazioni.
  const netto = Number(bt.net_profit);
  const tolleranza = Math.max(1, Math.abs(netto) * 1e-4);
  if (report.righe.length !== Number(bt.total_trades) || !(Math.abs(report.net_open_included - netto) <= tolleranza)) {
    return fail('report_mismatch', `TradingView ha un report diverso da quello del backtest #${backtest_id}: ${report.righe.length} trade e netto ${report.net_open_included} contro ${bt.total_trades} trade e netto ${netto}.`);
  }
  await nota(`Leggo ${report.righe.length} trade`);

  let letto;
  try {
    await nota('Carico le candele');
    letto = await leggiCandele({ evaluate, setTimeframe, sleep, backtest_tf: tf, from_ms: period.from_ms, to_ms: period.to_ms,
      prima_entrata_ms: report.righe.reduce((m, r) => (m === null || r.entry_time < m ? r.entry_time : m), null) });
  } finally {
    // Il grafico resta sul backtest diagnosticato. Un guasto qui non deve coprire quello vero.
    await Promise.resolve(setTimeframe({ timeframe: tf })).catch(() => null);
  }

  await nota('Calcolo i controlli');
  const { posizioni, unita } = costruisciPosizioni(report.righe, { initial_capital: Number(bt.initial_capital), candele: letto.candele, candela_ms: (minutiDi(letto.timeframe) ?? 0) * 60_000 || 1 });
  const { split_at_ms, checks, tables } = calcolaDiagnosi({
    posizioni, unita, period, backtest_tf: tf, candele_tf: letto.timeframe,
    // Candele che non coprono il periodo: cosa succede dopo l'uscita si saprebbe solo per gli ultimi trade.
    candele: letto.copre ? letto.candele : [],
  });

  const misure = {
    schema: 1,
    backtest_id,
    period: { from, to, split_at: giorno(split_at_ms) },
    identity: { trades: report.righe.length, net_profit: report.net_open_included },
    positions: posizioni.length,
    unit: unita,
    candles: { timeframe: letto.timeframe, backtest_timeframe: tf, from: giorno(letto.from), to: giorno(letto.to) },
    checks,
    tables,
  };
  const esito = await api.putMeasurements(analysis_id, misure);
  if (!esito.ok) return fail('measurements_rejected', esito.message);

  return { ok: true, analysis_id, period: misure.period, candles: misure.candles, unit: unita, checks, tables, ...versione };
}
