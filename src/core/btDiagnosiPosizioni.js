/**
 * Dalle righe dei trade di TradingView alle entrate, misurate in R. Modulo puro: niente pagina, niente
 * piattaforma.
 *
 * PERCHE' IN R. Una strategia che rischia lo 0,2% del capitale fa trade di soldi sempre diversi, e
 * un future vale 50 $ a punto: in dollari due trade non si confrontano. 1R e' quanto si perde quando
 * un trade va fino allo stop. Nessuno ce lo dice: si deduce dalle perdite, senza leggere il codice.
 *
 * Una entrata puo' chiudersi in piu' righe (uscite parziali): qui si conta per ENTRATA, altrimenti
 * chi esce in tre volte avrebbe il triplo dei casi.
 */

/** Sotto questa dispersione le perdite piene valgono tutte la stessa quota di capitale. */
const DISPERSIONE_MAX = 0.25;
const PERIODO_ATR = 14;
/** Con meno perdite piene di cosi' il rischio non si deduce: si tirerebbe a indovinare. */
const PIENE_MIN = 10;
/** Quante righe vicine nel tempo danno il valore del punto di un'entrata. */
const VICINE = 25;

export function quantile(ordinati, q) {
  if (!ordinati.length) return null;
  const x = (ordinati.length - 1) * q;
  const i = Math.floor(x);
  const dopo = ordinati[Math.min(i + 1, ordinati.length - 1)];
  return ordinati[i] + (dopo - ordinati[i]) * (x - i);
}
const ordina = (v) => [...v].sort((a, b) => a - b);
const mediana = (v) => quantile(ordina(v), 0.5);
const positivo = (x) => Number.isFinite(x) && x > 0;

function raggruppa(righe) {
  const entrate = new Map();
  for (const r of righe) {
    const chiave = `${r.entry_time}|${r.entry_id}`;
    if (!entrate.has(chiave)) entrate.set(chiave, []);
    entrate.get(chiave).push(r);
  }
  return [...entrate.values()].sort((a, b) => a[0].entry_time - b[0].entry_time);
}

/**
 * Il valore di un punto, dai trade: sui future non e' 1. Il profitto di TradingView e' al netto delle
 * commissioni, quindi si rimettono: qui serve il movimento del prezzo, non il guadagno.
 */
const puntoDi = (r) => Math.abs(r.pnl + (r.commission || 0)) / (r.qty * Math.abs(r.exit_price - r.entry_price));
function valoreDelPunto(righe) {
  const v = righe.map(puntoDi).filter(positivo);
  return v.length ? mediana(v) : null;
}

/**
 * Lo stesso valore attorno a un momento: se lo strumento e' quotato in un'altra valuta cambia negli
 * anni, e uno solo per tutta la storia sposterebbe gli stop. La mediana delle righe vicine, non la
 * riga sola: su un movimento piccolo l'arrotondamento del profitto pesa troppo.
 */
function puntoNelTempo(righe) {
  const v = righe.map((r) => [r.entry_time, puntoDi(r)]).filter(([, x]) => positivo(x)).sort((a, b) => a[0] - b[0]);
  let i = 0;
  return (t) => {                                   // va chiamata con `t` crescente
    while (i < v.length && v[i][0] < t) i++;
    const vicine = v.slice(Math.max(0, i - VICINE), i + VICINE + 1).map(([, x]) => x);
    return vicine.length ? mediana(vicine) : null;
  };
}

/**
 * Il nome dell'uscita senza l'id dell'entrata: «SL_ENTRY_12» e' «SL». Chi numera le entrate numera
 * anche le uscite, e l'id puo' essere quello di un'ALTRA entrata: TradingView chiude in ordine
 * d'arrivo. Un'uscita che e' solo l'id di un'entrata e' il segnale contrario che ha girato il trade.
 */
function etichettaUscita(r, idEntrate) {
  const testo = String(r.exit_label ?? '');
  if (idEntrate.has(testo)) return 'Entrata opposta';
  for (let i = 1; i < testo.length; i++) {
    const netta = idEntrate.has(testo.slice(i)) ? testo.slice(0, i) : idEntrate.has(testo.slice(0, i)) ? testo.slice(i) : null;
    if (netta !== null) return netta.replace(/^[\s_:\-|]+|[\s_:\-|]+$/g, '') || testo;
  }
  return testo;
}

/** Capitale all'entrata: quello iniziale piu' le righe gia' chiuse in quel momento. */
function capitaleNelTempo(righe, iniziale) {
  const chiuse = [...righe].sort((a, b) => a.exit_time - b.exit_time);
  let i = 0;
  let capitale = iniziale;
  return (t) => {                                   // va chiamata con `t` crescente
    while (i < chiuse.length && chiuse[i].exit_time <= t) capitale += chiuse[i++].pnl;
    return capitale;
  };
}

/** ATR di Wilder per candela; null finche' non ci sono abbastanza candele. */
function atrPerCandela(candele) {
  const out = new Array(candele.length).fill(null);
  let atr = 0;
  for (let i = 0; i < candele.length; i++) {
    const [, , h, l] = candele[i];
    const prima = i > 0 ? candele[i - 1][4] : null;
    const tr = prima === null ? h - l : Math.max(h - l, Math.abs(h - prima), Math.abs(l - prima));
    if (i < PERIODO_ATR) {
      atr += tr / PERIODO_ATR;
      if (i === PERIODO_ATR - 1) out[i] = atr;
    } else {
      atr = (atr * (PERIODO_ATR - 1) + tr) / PERIODO_ATR;
      out[i] = atr;
    }
  }
  return out;
}

/** Indice della prima candela che comincia a `ms` o dopo. */
export function primaCandelaDa(candele, ms) {
  let lo = 0;
  let hi = candele.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (candele[m][0] * 1000 < ms) lo = m + 1; else hi = m;
  }
  return lo;
}

/** Il valore in R sotto cui sta meta' del guadagno lordo: quanto vale una vincita tipica. */
function targetTipico(posizioni) {
  const vincite = ordina(posizioni.map((p) => p.R).filter(positivo));
  const meta = vincite.reduce((s, r) => s + r, 0) / 2;
  let somma = 0;
  for (const r of vincite) {
    somma += r;
    if (somma >= meta) return r;
  }
  return null;
}

/**
 * @param righe `{ entry_time, entry_price, entry_id, side: 1|-1, exit_time, exit_price, exit_label, qty, pnl, runup, drawdown, commission }`, tempi in ms
 * @param candele `[time_sec, open, high, low, close]`, in ordine: servono solo a una strategia senza rischio costante
 * @param candela_ms durata di una candela: con candele piu' larghe del backtest serve a non leggere quella ancora aperta all'entrata
 * @returns `{ posizioni, unita }`. Una posizione di cui non si conosce la distanza dello stop ha `d`, `R`, `mfeR`, `maeR` a null.
 */
export function costruisciPosizioni(righe, { initial_capital, candele, candela_ms = 1 }) {
  const pv = valoreDelPunto(righe);
  const puntoA = puntoNelTempo(righe);
  const capitaleA = capitaleNelTempo(righe, initial_capital);
  const idEntrate = new Set(righe.map((r) => String(r.entry_id ?? '')).filter(Boolean));

  const posizioni = raggruppa(righe).map((gambe) => {
    const ultima = gambe.reduce((a, b) => (b.exit_time >= a.exit_time ? b : a));
    const punto = puntoA(gambe[0].entry_time);
    const perUnita = (campo) => Math.max(0, ...gambe.map((g) => Math.abs(g[campo] || 0) / (g.qty * punto)).filter(Number.isFinite));
    return {
      entry_time: gambe[0].entry_time, exit_time: ultima.exit_time, side: gambe[0].side,
      entry_price: gambe[0].entry_price, exit_price: ultima.exit_price, exit_label: etichettaUscita(ultima, idEntrate),
      qty: gambe.reduce((s, g) => s + g.qty, 0), pnl: gambe.reduce((s, g) => s + g.pnl, 0),
      // Uno stop puo' chiudere piu' ordini insieme (TP1 e TP2): stessa uscita, piu' righe.
      intera: gambe.every((g) => g.exit_time === ultima.exit_time), punto, capitale: capitaleA(gambe[0].entry_time), mfe: perUnita('runup'), mae: perUnita('drawdown'),
    };
  });

  // Le perdite piene: quelle chiuse in una volta sola, non le mezze perdite di chi e' uscito prima.
  const perdite = posizioni.filter((p) => p.pnl < 0 && p.intera && p.capitale > 0);
  const quote = ordina(perdite.map((p) => -p.pnl / p.capitale));
  const soglia = quote.length ? quantile(quote, 0.9) / 2 : null;
  const piene = perdite.filter((p) => -p.pnl / p.capitale >= soglia);
  const pieneQuote = ordina(piene.map((p) => -p.pnl / p.capitale));
  const rischio = quantile(pieneQuote, 0.5);
  const dispersione = rischio ? (quantile(pieneQuote, 0.75) - quantile(pieneQuote, 0.25)) / rischio : null;

  let kind = null;
  let distanza = () => null;
  if (positivo(pv) && piene.length >= PIENE_MIN) {
    if (dispersione <= DISPERSIONE_MAX) {
      kind = 'risk';
      distanza = (p) => (rischio * p.capitale) / (p.qty * p.punto);
    } else {
      const atr = atrPerCandela(candele);
      // L'ultima candela gia' FINITA all'entrata: quella aperta contiene prezzi venuti dopo.
      const atrA = (p) => atr[primaCandelaDa(candele, p.entry_time - candela_ms + 1) - 1] ?? null;
      const multipli = piene.map((p) => Math.abs(p.exit_price - p.entry_price) / atrA(p)).filter(positivo);
      if (multipli.length) {
        const k = mediana(multipli);
        kind = 'atr';
        distanza = (p) => { const a = atrA(p); return positivo(a) ? k * a : null; };
      }
    }
  }

  const finite = posizioni.map(({ intera, punto, capitale, mfe, mae, ...p }) => {
    const d = distanza({ ...p, capitale, punto });
    const ok = positivo(d);
    return { ...p, d: ok ? d : null, R: ok ? p.pnl / (d * p.qty * punto) : null, mfeR: ok ? mfe / d : null, maeR: ok ? -mae / d : null };
  });

  return {
    posizioni: finite,
    unita: {
      kind,
      risk_pct: kind === 'risk' ? rischio : null,
      dispersion: dispersione,
      point_value: pv,
      typical_target: kind === null ? null : targetTipico(finite),
    },
  };
}
