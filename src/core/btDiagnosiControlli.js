/**
 * I controlli della diagnosi: dove perde la strategia, e quanto c'e' da fidarsi. Modulo puro.
 *
 * Ogni misura ha accanto il suo caso (cosa farebbe un prezzo senza direzione), l'incertezza e le due
 * meta' del periodo. Lo STATO lo decide questo file, non il modello: una causa che i numeri non
 * mostrano resta `not_shown`.
 *
 * I costi non sono qui di proposito: si simulano a parte.
 */
import { primaCandelaDa, quantile } from './btDiagnosiPosizioni.js';

const SEME = 20261215;
const GIRI = 2000;
const CASI_MIN = 30;
const CASI_CONFERMA = 100;
const PERDITA_PIENA = -0.75;
const GIORNI_DOPO_USCITA = 10;
const MIGLIORA_STOP = 0.10;
const GIORNO_MS = 86_400_000;

const GIORNI = ['Domenica', 'Lunedì', 'Martedì', 'Mercoledì', 'Giovedì', 'Venerdì', 'Sabato'];

const tondo = (x) => (Number.isFinite(x) ? Math.round(x * 1e6) / 1e6 : null);
const somma = (v) => v.reduce((s, x) => s + x, 0);
const media = (v) => (v.length ? somma(v) / v.length : null);
const giornoDi = (ms) => Math.floor(ms / GIORNO_MS);
const inR = (x) => `${x > 0 ? '+' : ''}${x.toFixed(2).replace('.', ',')}R`;

/** "15" -> 15, "D"/"1D" -> 1440, "240" -> 240. null se non e' un timeframe in minuti o piu'. */
export function minutiDi(tf) {
  const m = /^(\d*)([DWM]?)$/i.exec(String(tf ?? '').trim());
  if (!m || (!m[1] && !m[2])) return null;
  return Number(m[1] || 1) * { '': 1, D: 1440, W: 10_080, M: 43_200 }[m[2].toUpperCase()];
}

/**
 * Da `dopo_ms` in poi, quale livello si tocca prima? `su` e `giu` sono multipli di `unita` dal
 * prezzo d'entrata, nel verso del trade. Una candela che li tocca tutti e due vale 'giu': dentro la
 * candela l'ordine non si sa, e nel dubbio si prende il peggio.
 *
 * @returns 'su' | 'giu' | { aperta: R all'ultima chiusura vista } | null se non c'e' neanche una candela
 */
export function gara(candele, p, { dopo_ms, su, giu, unita, max_candele, fine_ms }) {
  const inUnita = (prezzo) => (p.side * (prezzo - p.entry_price)) / unita;
  let ultima = null;
  const da = primaCandelaDa(candele, dopo_ms);
  for (let i = da; i < candele.length && i < da + max_candele; i++) {
    const [t, , h, l, chiusura] = candele[i];
    if (t * 1000 >= fine_ms) break;
    if (inUnita(p.side > 0 ? l : h) <= giu) return 'giu';
    if (inUnita(p.side > 0 ? h : l) >= su) return 'su';
    ultima = inUnita(chiusura);
  }
  return ultima === null ? null : { aperta: ultima };
}

/** Generatore con seme (mulberry32): stessi dati, stessi numeri. */
function casuale(seme) {
  let a = seme >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Ricampiona i GIORNI, non i trade: piu' entrate dello stesso giorno nascono spesso dallo stesso
 * movimento, e contarle come prove indipendenti darebbe certezze false. `gruppo` (0 o 1) serve alla
 * differenza fra due medie; senza, e' la media.
 */
function ricampiona(valori, { seme, giri, livello, differenza = false }) {
  const giorni = new Map();
  for (const { giorno, v, gruppo = 0 } of valori) {
    if (!giorni.has(giorno)) giorni.set(giorno, [0, 0, 0, 0]);
    const g = giorni.get(giorno);
    g[gruppo * 2] += v;
    g[gruppo * 2 + 1] += 1;
  }
  const blocchi = [...giorni.values()];
  if (blocchi.length < 2) return null;

  const rnd = casuale(seme);
  const esiti = [];
  for (let k = 0; k < giri; k++) {
    let [s0, n0, s1, n1] = [0, 0, 0, 0];
    for (let j = 0; j < blocchi.length; j++) {
      const b = blocchi[Math.floor(rnd() * blocchi.length)];
      s0 += b[0]; n0 += b[1]; s1 += b[2]; n1 += b[3];
    }
    if (n0 === 0 || (differenza && n1 === 0)) continue;
    esiti.push(differenza ? s0 / n0 - s1 / n1 : s0 / n0);
  }
  if (!esiti.length) return null;
  esiti.sort((a, b) => a - b);
  return [quantile(esiti, (1 - livello) / 2), quantile(esiti, (1 + livello) / 2)];
}

/** Intervallo della media di `[{ giorno, v }]`. Null se i giorni sono meno di due. */
export function intervallo(valori, { seme, giri, livello }) {
  return ricampiona(valori, { seme, giri, livello });
}

/**
 * Quante volte, rimescolando i risultati fra le fasce, la peggiore viene cosi' male o peggio. Fra 24
 * ore ce n'e' sempre una peggiore, e con vincite rare e grosse puo' sembrarlo molto: l'intervallo da
 * solo lascerebbe passare troppi falsi allarmi. Si rimescolano i blocchi giorno × fascia, perche' i
 * trade dello stesso momento vanno insieme. Una strategia che perde ovunque uguale non c'entra: qui
 * si chiede se quella fascia e' peggiore delle altre.
 */
function probabilitaPerCaso(gruppi, peggiore) {
  const blocchi = gruppi.flatMap(({ casi }, fascia) => {
    const m = new Map();
    for (const p of casi) {
      const g = giornoDi(p.entry_time);
      if (!m.has(g)) m.set(g, { fascia, s: 0, n: 0 });
      const b = m.get(g);
      b.s += p.R; b.n++;
    }
    return [...m.values()];
  });
  const generale = somma(blocchi.map((b) => b.s)) / somma(blocchi.map((b) => b.n));
  const scarto = (s, n) => (n ? (s / n - generale) * Math.sqrt(n) : 0);
  const visto = scarto(somma(peggiore.casi.map((p) => p.R)), peggiore.casi.length);
  const rnd = casuale(SEME);
  const fascia = blocchi.map((b) => b.fascia);
  let peggio = 0;
  for (let g = 0; g < GIRI; g++) {
    for (let i = fascia.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      [fascia[i], fascia[j]] = [fascia[j], fascia[i]];
    }
    const s = new Float64Array(gruppi.length);
    const n = new Float64Array(gruppi.length);
    for (let i = 0; i < blocchi.length; i++) { s[fascia[i]] += blocchi[i].s; n[fascia[i]] += blocchi[i].n; }
    let minimo = Infinity;
    for (let f = 0; f < gruppi.length; f++) minimo = Math.min(minimo, scarto(s[f], n[f]));
    if (minimo <= visto + 1e-12) peggio++;
  }
  return (peggio + 1) / (GIRI + 1);
}

const IC = (valori, livello = 0.95) => intervallo(valori, { seme: SEME, giri: GIRI, livello });
const valoriDi = (casi, f) => casi.map((p) => ({ giorno: giornoDi(p.entry_time), v: f(p) }));

function candelePerGiorno(candele) {
  const n = new Map();
  for (const k of candele) { const g = giornoDi(k[0] * 1000); n.set(g, (n.get(g) || 0) + 1); }
  return n.size ? Math.max(1, Math.round(quantile([...n.values()].sort((a, b) => a - b), 0.5))) : 1;
}

/** Raggruppa per etichetta, nell'ordine dato o in quello d'arrivo. */
function fasce(posizioni, etichetta, ordine = null) {
  const m = new Map((ordine ?? []).map((k) => [k, []]));
  for (const p of posizioni) {
    const k = etichetta(p);
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(p);
  }
  return [...m.entries()].filter(([, casi]) => casi.length).map(([label, casi]) => ({ label, casi }));
}

const righeDi = (gruppi) => gruppi.map(({ label, casi }) => ({
  label: String(label), n: casi.length, r_mean: tondo(media(casi.map((p) => p.R))), r_total: tondo(somma(casi.map((p) => p.R))),
}));

/**
 * Al massimo 30 righe: le etichette d'uscita le scrive la strategia e possono essere una per trade
 * («ENTRY_4012» chiude l'entrata opposta). Quelle rare perdono il numero e si contano insieme; un
 * «TP1» usato spesso resta distinto da «TP2».
 */
function fasceUscita(posizioni) {
  const volte = new Map();
  for (const p of posizioni) volte.set(p.exit_label, (volte.get(p.exit_label) || 0) + 1);
  const nome = (p) => {
    const t = String(p.exit_label || '');
    const pulita = volte.get(p.exit_label) >= CASI_MIN ? t : t.replace(/[\s_#\-]*\d+/g, '');
    return (pulita || t || 'Senza nome').slice(0, 60);
  };
  const tutte = fasce(posizioni, nome).sort((a, b) => b.casi.length - a.casi.length);
  if (tutte.length <= 30) return tutte;
  return [...tutte.slice(0, 29), { label: 'Altre', casi: tutte.slice(29).flatMap((f) => f.casi) }];
}

/** Quattro fasce con lo stesso numero di trade, per distanza dello stop in % del prezzo. */
function fasceStop(posizioni) {
  if (!posizioni.length) return [];
  const pct = (p) => (p.d / p.entry_price) * 100;
  const ord = posizioni.map(pct).sort((a, b) => a - b);
  const [q1, q2, q3] = [0.25, 0.5, 0.75].map((q) => quantile(ord, q));
  const t = (x) => x.toFixed(3).replace('.', ',');
  const nomi = [`Fino a ${t(q1)}%`, `${t(q1)}–${t(q2)}%`, `${t(q2)}–${t(q3)}%`, `Oltre ${t(q3)}%`];
  return fasce(posizioni, (p) => { const x = pct(p); return nomi[x <= q1 ? 0 : x <= q2 ? 1 : x <= q3 ? 2 : 3]; }, nomi);
}

/**
 * @param period `{ from_ms, to_ms }`, `to_ms` escluso: nessuna gara guarda una candela che comincia da li' in poi
 * @returns `{ split_at_ms, checks, tables }`, pronti per la piattaforma: solo numeri finiti o null
 */
export function calcolaDiagnosi({ posizioni, unita, candele, candele_tf, backtest_tf, period }) {
  const P = unita.kind === null ? [] : posizioni.filter((p) => Number.isFinite(p.R));
  const target = unita.typical_target;

  // Le due meta' del TEMPO, non dei trade: un vantaggio sparito di recente si vede qui.
  const tempi = P.map((p) => p.entry_time);
  const meta = P.length ? (tempi.reduce((a, b) => Math.min(a, b)) + tempi.reduce((a, b) => Math.max(a, b))) / 2 : 0;
  const inDue = (casi, f) => {
    const h = [f(casi.filter((p) => p.entry_time < meta)), f(casi.filter((p) => p.entry_time >= meta))];
    return h.every(Number.isFinite) ? h : null;
  };

  const tfBt = minutiDi(backtest_tf);
  const larghe = candele.length > 0 && minutiDi(candele_tf) > tfBt;
  const max_candele = GIORNI_DOPO_USCITA * candelePerGiorno(candele);
  const primaMs = candele.length ? candele[0][0] * 1000 : Infinity;
  const coperte = P.filter((p) => p.exit_time >= primaMs);
  // `exit_time` e' l'inizio della candela d'uscita: si riparte da quando e' finita.
  //
  // Prima pero' si guarda la candela che contiene l'uscita. Se e' arrivata fino a `giu` ci e' arrivata
  // DOPO l'uscita (prima c'era lo stop): contarla come «ancora viva» trasformerebbe stop certi in
  // guadagni. Se l'entrata e' nella stessa candela l'ordine non si sa: `incerto` dice cosa rispondere.
  const corsa = (p, su, giu, unitaPrezzo, incerto) => {
    const dopo_ms = p.exit_time + tfBt * 60_000;
    for (let i = Math.max(0, primaCandelaDa(candele, p.exit_time + 1) - 1); i < candele.length && candele[i][0] * 1000 < dopo_ms; i++) {
      const [t, , h, l] = candele[i];
      if ((p.side * ((p.side > 0 ? l : h) - p.entry_price)) / unitaPrezzo <= giu) return t * 1000 > p.entry_time ? 'giu' : incerto;
    }
    return gara(candele, p, { dopo_ms, su, giu, unita: unitaPrezzo, max_candele, fine_ms: period.to_ms });
  };

  /**
   * `problema`: i numeri mostrano il difetto al netto dell'incertezza. `regge(v)`: il valore di una
   * meta' va nella stessa direzione. Il motivo deve stare in tutte e due, o resta un sospetto.
   */
  const controllo = ({ key, cause, unit, n, value, baseline, ci = null, halves = null, problema, regge, stabile, note = '', dopoUscita = false }) => {
    let status;
    if (n < CASI_MIN || !Number.isFinite(value) || ci === null) status = 'insufficient';
    else if (!problema) status = 'not_shown';
    else status = n >= CASI_CONFERMA && halves !== null && (stabile ?? halves.every(regge)) ? 'confirmed' : 'possible';
    if (status === 'confirmed' && dopoUscita && larghe) status = 'possible';
    return {
      key, cause, status, n, value: tondo(value), baseline: tondo(baseline), ci: ci === null ? null : ci.map(tondo),
      halves: halves === null ? null : halves.map(tondo), unit, note,
    };
  };
  const quota = (casi, f) => media(casi.map((p) => (f(p) ? 1 : 0)));
  const mediaR = (casi) => media(casi.map((p) => p.R));
  const checks = [];

  // ── C'e' un vantaggio? ──
  const ciEdge = IC(valoriDi(P, (p) => p.R));
  const metaEdge = inDue(P, mediaR);
  checks.push(controllo({
    key: 'edge', cause: 'no_edge', unit: 'R', n: P.length, value: mediaR(P), baseline: 0, ci: ciEdge, halves: metaEdge,
    problema: ciEdge !== null && ciEdge[0] <= 0, stabile: metaEdge !== null && metaEdge.some((v) => v <= 0),
  }));

  // ── Entrata: quante vanno subito contro ──
  const subitoContro = (p) => p.R <= PERDITA_PIENA && p.mfeR < 0.25;
  const ciMai = IC(valoriDi(P, (p) => (subitoContro(p) ? 1 : 0)));
  checks.push(controllo({
    key: 'never_in_profit', cause: 'entry', unit: 'share', n: P.length, value: quota(P, subitoContro), baseline: 0.2, ci: ciMai,
    halves: inDue(P, (c) => quota(c, subitoContro)), problema: ciMai !== null && ciMai[0] > 0.2, regge: (v) => v > 0.2,
  }));

  // ── Stop: dopo una perdita piena il prezzo torna all'entrata? ──
  const piene = coperte.filter((p) => p.R <= PERDITA_PIENA);
  const tornate = piene
    .map((p) => {
      const perdita = p.side * (p.entry_price - p.exit_price);
      return { ...p, esito: perdita > 0 ? corsa(p, 0, -2, perdita, null) : null };
    })
    .filter((p) => p.esito === 'su' || p.esito === 'giu');
  const torna = (p) => p.esito === 'su';
  const ciTorna = IC(valoriDi(tornate, (p) => (torna(p) ? 1 : 0)));
  checks.push(controllo({
    key: 'stop_recovery', cause: 'stop', unit: 'share', n: tornate.length, value: quota(tornate, torna), baseline: 0.5, ci: ciTorna,
    halves: inDue(tornate, (c) => quota(c, torna)), problema: ciTorna !== null && ciTorna[0] > 0.5, regge: (v) => v > 0.5, dopoUscita: true,
  }));

  // ── Stop piu' largo, a parita' di soldi rischiati: quantita' divisa per k, quindi anche gli R ──
  // Solo con un rischio costante: altrimenti 1R e' la perdita mediana, non lo stop di quel trade. E
  // solo con un vantaggio dimostrato: la variazione si divide per il guadagno, che vicino a zero la
  // fa esplodere.
  const perche = unita.kind === 'atr' ? 'Lo stop non rischia sempre la stessa quota di capitale: il confronto non si fa.'
    : ciEdge === null || ciEdge[0] <= 0 ? 'Il vantaggio della strategia non è dimostrato: il confronto non ha senso.' : '';
  for (const k of [1.5, 2]) {
    const delta = new Map();
    if (target > 0 && perche === '') {
      for (const p of piene) {
        const esito = corsa(p, target, -k, p.d, 'giu');
        // Chi ha gia' perso piu' di k (un salto di prezzo) avrebbe perso lo stesso: non migliora.
        if (esito !== null) delta.set(p, p.R <= -k ? 0 : (esito === 'su' ? target : esito === 'giu' ? -k : esito.aperta) - p.R);
      }
    }
    const nuovo = (p) => (p.R + (delta.get(p) ?? 0)) / k;
    const cambio = (casi) => {
      const S = somma(casi.map((p) => p.R));
      return S > 0 ? somma(casi.map(nuovo)) / S - 1 : null;
    };
    const value = perche === '' ? cambio(coperte) : null;
    // L'incertezza e' sulla differenza trade per trade; si divide per il guadagno medio solo per
    // scriverla nella stessa unita' del valore.
    const ciDiff = value === null ? null : IC(valoriDi(coperte, (p) => nuovo(p) - p.R));
    const ci = ciDiff === null ? null : ciDiff.map((x) => x / mediaR(coperte));
    checks.push(controllo({
      key: `wider_stop_${k * 100}`, cause: 'stop', unit: 'change', n: delta.size, value, baseline: 0, ci,
      halves: value === null ? null : inDue(coperte, cambio), problema: ci !== null && ci[0] > 0 && value > MIGLIORA_STOP,
      regge: (v) => v > 0, dopoUscita: true, note: coperte.length ? perche : '',
    }));
  }

  // ── Uscita: i pareggi dopo un buon guadagno sarebbero arrivati al target? ──
  const pareggi = !(target > 0) ? [] : coperte
    .filter((p) => Math.abs(p.R) < 0.25 && p.mfeR >= 0.5)
    .map((p) => ({ ...p, esito: corsa(p, target, -1, p.d, null), caso: Math.min(1, Math.max(0, ((p.side * (p.exit_price - p.entry_price)) / p.d + 1) / (target + 1))) }))
    .filter((p) => p.esito === 'su' || p.esito === 'giu');
  const caso = media(pareggi.map((p) => p.caso));
  const ciPari = IC(valoriDi(pareggi, (p) => (torna(p) ? 1 : 0)));
  checks.push(controllo({
    key: 'exit_giveback', cause: 'exit', unit: 'share', n: pareggi.length, value: quota(pareggi, torna), baseline: caso, ci: ciPari,
    halves: inDue(pareggi, (c) => quota(c, torna)), problema: ciPari !== null && ciPari[0] > caso, regge: (v) => v > caso, dopoUscita: true,
  }));

  // ── Long contro short ──
  const lati = fasce(P, (p) => (p.side > 0 ? 'Long' : 'Short'), ['Long', 'Short']);
  if (lati.length < 2) {
    checks.push(controllo({ key: 'side', cause: 'side', unit: 'R', n: 0, value: null, baseline: 0, note: lati.length ? `Solo ${lati[0].label.toLowerCase()}: niente da confrontare.` : '' }));
  } else {
    const [forte, debole] = [...lati].sort((a, b) => mediaR(b.casi) - mediaR(a.casi));
    const segnoForte = forte.casi[0].side;
    const scarto = (casi) => {
      const f = mediaR(casi.filter((p) => p.side === segnoForte));
      const d = mediaR(casi.filter((p) => p.side !== segnoForte));
      return f === null || d === null ? null : f - d;
    };
    const ciForte = IC(valoriDi(forte.casi, (p) => p.R));
    const ciDebole = IC(valoriDi(debole.casi, (p) => p.R));
    const ciScarto = ricampiona(
      P.map((p) => ({ giorno: giornoDi(p.entry_time), v: p.R, gruppo: p.side === segnoForte ? 0 : 1 })),
      { seme: SEME, giri: GIRI, livello: 0.95, differenza: true },
    );
    const tutti = ciForte !== null && ciDebole !== null && ciScarto !== null;
    checks.push(controllo({
      key: 'side', cause: 'side', unit: 'R', n: Math.min(forte.casi.length, debole.casi.length), value: scarto(P), baseline: 0,
      ci: tutti ? ciScarto : null, halves: inDue(P, scarto),
      problema: tutti && ciDebole[0] <= 0 && ciForte[0] > 0 && ciScarto[0] > 0, regge: (v) => v > 0,
      note: `${debole.label} ${inR(mediaR(debole.casi))}, ${forte.label.toLowerCase()} ${inR(mediaR(forte.casi))}`,
    }));
  }

  // ── Momenti: la fascia peggiore, con un intervallo piu' severo quante piu' fasce si provano ──
  const ora = (p) => new Date(p.entry_time).getUTCHours();
  const gruppi = {
    weekday: fasce(P, (p) => GIORNI[new Date(p.entry_time).getUTCDay()], [...GIORNI.slice(1), GIORNI[0]]),
    hour: fasce(P, (p) => `${String(ora(p)).padStart(2, '0')}:00 UTC`, Array.from({ length: 24 }, (_, h) => `${String(h).padStart(2, '0')}:00 UTC`)),
    stop_width: fasceStop(P),
  };
  for (const key of ['weekday', 'hour', 'stop_width']) {
    const buone = gruppi[key].filter((f) => f.casi.length >= CASI_MIN);
    if (buone.length < 2) {
      checks.push(controllo({ key, cause: 'timing', unit: 'R', n: 0, value: null, baseline: 0 }));
      continue;
    }
    const peggiore = buone.reduce((a, b) => (mediaR(b.casi) < mediaR(a.casi) ? b : a));
    const ci = IC(valoriDi(peggiore.casi, (p) => p.R), 1 - 0.05 / buone.length);
    const caso = probabilitaPerCaso(buone, peggiore);
    checks.push(controllo({
      key, cause: 'timing', unit: 'R', n: peggiore.casi.length, value: mediaR(peggiore.casi), baseline: 0, ci,
      halves: inDue(peggiore.casi, mediaR), problema: ci !== null && ci[1] < 0 && caso < 0.025, regge: (v) => v < 0,
      note: `La peggiore di ${buone.length}: ${peggiore.label}`,
    }));
  }

  const anni = fasce(P, (p) => String(new Date(p.entry_time).getUTCFullYear())).slice(-30);
  return {
    split_at_ms: P.length ? meta : null,
    checks,
    tables: [
      { key: 'exits', rows: righeDi(fasceUscita(P)) },
      { key: 'years', rows: righeDi(anni) },
      { key: 'side', rows: righeDi(lati) },
      ...['weekday', 'hour', 'stop_width'].map((key) => ({ key, rows: righeDi(gruppi[key]) })),
    ],
  };
}
