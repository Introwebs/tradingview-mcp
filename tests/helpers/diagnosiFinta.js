/** Trade e candele sintetici per la diagnosi: esiti noti, nessuna casualita'. */
export const ORA = 3_600_000;
export const GIORNO = 86_400_000;
export const INIZIO = Date.UTC(2020, 0, 6);          // un lunedi'

/** La i-esima entrata vince? Distribuisce `quota` vincite in modo uniforme. */
export const vince = (i, quota) => Math.floor((i + 1) * quota) > Math.floor(i * quota);

/**
 * Righe come le legge la pagina. Una perdita vale sempre lo stop pieno, una vincita `rr` volte lo
 * stop. Con `qtyFissa` la quantita' non dipende dal capitale e il rischio non e' costante.
 */
export function sintetici({ n = 200, rischio = 0.002, rr = 3, quotaVinte = 0.3, pv = 1, qtyFissa = null, passo = 6 * ORA }) {
  let capitale = 100_000;
  const righe = [];
  for (let i = 0; i < n; i++) {
    const d = 20 + ((i * 37) % 100);
    const side = i % 2 === 0 ? 1 : -1;
    const entry_price = 30_000;
    const r = vince(i, quotaVinte) ? rr : -1;
    const qty = qtyFissa ?? (capitale * rischio) / (d * pv);
    const pnl = r * d * qty * pv;
    const entry_time = INIZIO + i * passo;
    righe.push({
      entry_time, entry_price, entry_id: 'E', side,
      exit_time: entry_time + 2 * ORA, exit_price: entry_price + side * r * d, exit_label: r > 0 ? 'TP' : 'SL',
      qty, pnl, runup: (r > 0 ? r : 0.5) * d * qty * pv, drawdown: (r > 0 ? 0.3 : 1) * d * qty * pv, commission: 0,
    });
    capitale += pnl;
  }
  return righe;
}

/** Candele orarie ferme attorno a `prezzo`: ATR = `ampiezza`. */
export const candeleFerme = (n, { da = INIZIO - 48 * ORA, prezzo = 30_000, ampiezza = 40 } = {}) =>
  Array.from({ length: n }, (_, i) => [(da + i * ORA) / 1000, prezzo, prezzo + ampiezza / 2, prezzo - ampiezza / 2, prezzo]);

/** Una posizione gia' in R, per i controlli: 1R = 50 punti, entrata a 30.000. */
export function pos(i, over = {}) {
  const R = over.R ?? -1;
  const side = over.side ?? 1;
  const entry_time = over.entry_time ?? INIZIO + i * 6 * ORA;
  return {
    entry_time, exit_time: entry_time + ORA, side, entry_price: 30_000, exit_price: 30_000 + side * R * 50,
    exit_label: R > 0 ? 'TP' : 'SL', qty: 1, pnl: R * 50, d: 50, R, mfeR: Math.max(R, 0.5), maeR: Math.min(R, -0.3), ...over,
  };
}
