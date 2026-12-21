/**
 * Quale versione della strategia c'e' sul grafico, e come metterci quella giusta: senza editor.
 *
 * Perche' esiste (21/12/2026, backtest #1855): una replica della 1.6.0 e' finita su un grafico con la
 * 1.7.0 e l'ha corrotta. L'identita' si prova sul CODICE: pine-facade restituisce il sorgente della
 * versione che lo studio dichiara, e si confronta con quello della piattaforma.
 *
 * Qui non si salva ne' si modifica nessuno script Pine. E tutto si indirizza per id: mentre la
 * versione nuova e quella vecchia convivono sul grafico, hanno lo stesso titolo.
 */
import { evaluate as realEvaluate, safeString } from '../connection.js';
import { setInputs as realSetInputs } from './indicators.js';
import { readInputsInfo, readInputValues, readStrategyLoading, readStudyStatus, readbackMatches } from './btChart.js';
import { classifyInputs } from './btInputs.js';
import { resolveInputKeys } from './btCost.js';
import { codiceGuasto } from './btErrori.js';
import { readDeepState as realReadDeepState, studioCorrotto, SEGNO_REPORT } from './btDeep.js';

const CHART_API = 'window.TradingViewApi._activeChartWidgetWV.value()';
const FACADE = 'https://pine-facade.tradingview.com/pine-facade';
const realSleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Una lettura per versione: oltre le ultime 50 si smette di cercare.
const MAX_VERSIONI = 50;

/**
 * Il codice a meno di a capo, spazi in fondo alle righe e tutto cio' che e' vuoto in testa e in coda al
 * testo (BOM compreso): la piattaforma lo taglia quando riceve il codice (TrimStrings), TradingView no.
 * Il rientro delle altre righe conta.
 */
export function normalizzaCodice(s) {
  return String(s ?? '').replace(/^[\s\uFEFF\u200B]+/, '').replace(/\r\n/g, '\n').split('\n').map((r) => r.trimEnd()).join('\n').replace(/\n+$/, '');
}

// ── Letture e azioni nella pagina ────────────────────────────────────────────────────────────────

/** Script e versione che lo studio dichiara. Campi null quando non si leggono. */
async function leggiIdentita(entityId, evaluate) {
  try {
    const r = await evaluate(`
      (function() {
        try {
          var mi = ${CHART_API}.getStudyById(${safeString(entityId)})._study.metaInfo();
          return { script_id: mi.scriptIdPart || null, tv_version: (mi.pine && mi.pine.version) ? String(mi.pine.version) : null };
        } catch (e) { return null; }
      })()
    `);
    return { script_id: r?.script_id ?? null, tv_version: r?.tv_version ?? null };
  } catch {
    return { script_id: null, tv_version: null };
  }
}

/** Nella pagina: una richiesta che non risponde in 10 s vale come non letta, invece di tenere appesa la chiamata. */
const ENTRO = `(function(p) {
  var t;
  var scade = new Promise(function(res) { t = setTimeout(function() { res({ motivo: 'nessuna risposta in tempo' }); }, 10000); });
  return Promise.race([p, scade]).then(function(r) { clearTimeout(t); return r; });
})`;

/** Il sorgente di una versione salvata: `{ source }`, `{ assente: true }` (404) o `{ motivo }`. */
async function leggiSorgente(scriptId, versione, evaluate) {
  try {
    return await evaluate(`
      ${ENTRO}(fetch('${FACADE}/get/' + encodeURIComponent(${safeString(scriptId)}) + '/' + ${safeString(versione)}, { credentials: 'include' })
        .then(function(r) {
          if (r.status === 404) return { assente: true };
          if (!r.ok) return { motivo: 'HTTP ' + r.status };
          return r.json().then(function(d) { return { source: (d && d.source) || '' }; });
        })
        .catch(function(e) { return { motivo: e.message }; }))
    `, { awaitPromise: true }) ?? { motivo: 'nessuna risposta dalla pagina' };
  } catch (e) {
    return { motivo: e.message };
  }
}

/** Gli script salvati nell'account con l'ultima versione (`[{ id, nomi, ultima }]`), o null se l'elenco non si legge. */
async function scriptSalvati(evaluate) {
  try {
    const l = await evaluate(`
      ${ENTRO}(fetch('${FACADE}/list/?filter=saved', { credentials: 'include' })
        .then(function(r) { return r.json(); })
        .then(function(l) { return l.map(function(s) { return { id: s.scriptIdPart, nomi: [s.scriptName || '', s.scriptTitle || ''], ultima: parseInt(s.version, 10) }; }); })
        .catch(function() { return null; }))
    `, { awaitPromise: true });
    return Array.isArray(l) ? l.filter((s) => s.id && s.ultima > 0) : null;
  } catch {
    return null;
  }
}

/** Gli studi sul grafico con il loro script, o null se l'elenco non si legge. */
export async function elencoStudi(evaluate = realEvaluate) {
  try {
    const l = await evaluate(`
      (function() {
        try {
          var chart = ${CHART_API};
          return chart.getAllStudies().map(function(s) {
            var id = null, strategia = false;
            try {
              var st = chart.getStudyById(s.id)._study;
              strategia = typeof st.reportData === 'function';
              id = st.metaInfo().scriptIdPart || null;
            } catch (e) {}
            return { id: s.id, name: s.name || s.title || null, script_id: id, strategia: strategia };
          });
        } catch (e) { return null; }
      })()
    `);
    return Array.isArray(l) ? l : null;
  } catch {
    return null;
  }
}

/** Toglie uno studio. Non dice se ci e' riuscito: chi chiama lo rilegge dal grafico. */
async function togliStudio(entityId, evaluate) {
  try {
    await evaluate(`(function() { try { ${CHART_API}.removeEntity(${safeString(entityId)}); } catch (e) {} })()`);
  } catch { /* si rilegge */ }
}

/**
 * `insertStudy` con la versione. Oltre `timeoutMs` si rinuncia: uno studio arrivato tardi si toglie da solo.
 * Insieme allo studio nasce il segno «report da provare» (btDeep.js), col riferimento letto prima: messo
 * qui, resta anche se dopo si interrompe qualcosa.
 */
async function inserisciStudio(scriptId, versione, riferimento, evaluate, timeoutMs) {
  try {
    return await evaluate(`
      new Promise(function(res) {
        var chart = ${CHART_API};
        var finito = false;
        var t = null;
        function chiudi(x) { if (finito) return; finito = true; clearTimeout(t); res(x); }
        t = setTimeout(function() { chiudi({ motivo: 'nessuna risposta in tempo' }); }, ${Number(timeoutMs)});
        try {
          Promise.resolve(chart._chartWidget.insertStudy({ type: 'pine', pineId: ${safeString(scriptId)}, pineVersion: ${safeString(versione)} }, []))
            .then(function(s) {
              var id = s ? (typeof s.id === 'function' ? s.id() : s.id) : null;
              if (finito) { if (id) { try { chart.removeEntity(id); } catch (e) {} } return; }
              if (id) { (window.${SEGNO_REPORT} = window.${SEGNO_REPORT} || {})[id] = ${JSON.stringify(riferimento ?? null)}; }
              chiudi(id ? { id: id } : { motivo: 'la strategia non è stata aggiunta' });
            })
            .catch(function(e) { chiudi({ motivo: String((e && e.message) || e) }); });
        } catch (e) { chiudi({ motivo: e.message }); }
      })
    `, { awaitPromise: true }) ?? { motivo: 'nessuna risposta dalla pagina' };
  } catch (e) {
    return { motivo: e.message };
  }
}

/** Vero quando lo studio ha input leggibili e ha finito di caricarsi. */
async function attendiCaricamento(entityId, { evaluate, sleep, now, timeoutMs }) {
  const inizio = now();
  let partito = false;
  let fermoDa = null;
  while (now() - inizio < timeoutMs) {
    let pronto = false;
    try {
      const loading = await readStrategyLoading(entityId, { evaluate });
      if (loading === true) partito = true;
      pronto = loading === false && Object.keys(await readInputValues(entityId, { evaluate })).length > 0;
    } catch { /* si riprova */ }
    if (pronto) {
      // Il caricamento puo' non essere ancora partito: senza averlo visto si aspettano 2 s fermi.
      fermoDa ??= now();
      if (partito || now() - fermoDa >= 2000) return true;
    } else {
      fermoDa = null;
    }
    await sleep(250);
  }
  return false;
}

/** Le Proprieta' dello studio nella forma dell'archivio (id → nome, tipo, valore). `vuota`: nessun valore leggibile. */
async function leggiProprieta(entityId, evaluate) {
  const valori = await readInputValues(entityId, { evaluate });
  const { properties } = classifyInputs(await readInputsInfo(entityId, { evaluate }));
  return {
    vuota: !Object.keys(valori).length || !properties.length,
    proprieta: Object.fromEntries(properties.map((p) => [p.id, { name: p.name, type: p.type, value: valori[p.id] ?? null }])),
  };
}

/**
 * Default del codice e valore corrente di ogni input: `{ in_3: { def, val } }`, o null se lo studio non
 * si legge. Un campo che TradingView non da', o che non e' un valore semplice, manca.
 */
export async function leggiDefault(entityId, { evaluate = realEvaluate } = {}) {
  return await evaluate(`
    (function() {
      try {
        var studio = ${CHART_API}.getStudyById(${safeString(entityId)});
        var inputs = studio._study.metaInfo().inputs;
        if (!inputs) return null;
        var semplice = function(v) { return v !== undefined && v !== null && typeof v !== 'object'; };
        var out = {};
        inputs.forEach(function(i) {
          if (!i || !/^in_\\d+$/.test(i.id)) return;
          out[i.id] = {};
          if (semplice(i.defval)) out[i.id].def = i.defval;
        });
        try {
          (studio.getInputValues() || []).forEach(function(v) { if (v && out[v.id] && semplice(v.value)) out[v.id].val = v.value; });
        } catch (e) {}
        return out;
      } catch (e) { return null; }
    })()
  `) ?? null;
}

/**
 * Riporta gli input di logica ai default del codice (`metaInfo().inputs[].defval`): i default salvati
 * dall'utente su TradingView possono essere altri. Si scrive solo un valore dello stesso tipo di quello
 * che c'e'; i colori mai. Torna i nomi di quelli rimasti diversi.
 */
async function riportaAiDefault(entityId, { evaluate, setInputs, attesa }) {
  const def = {};
  for (const [id, x] of Object.entries(await leggiDefault(entityId, { evaluate }) ?? {})) {
    if (x.def !== undefined && !(typeof x.def === 'string' && x.def.length > 500)) def[id] = x.def;
  }
  const { logic } = classifyInputs(await readInputsInfo(entityId, { evaluate }));
  const diversi = async () => {
    const valori = await readInputValues(entityId, { evaluate });
    return logic.filter((i) => i.type !== 'color' && i.id in def && valori[i.id] != null
      && !readbackMatches({ [i.id]: def[i.id] }, valori)).map((i) => ({ ...i, stessoTipo: typeof valori[i.id] === typeof def[i.id] }));
  };
  const prima = await diversi();
  const daScrivere = prima.filter((i) => i.stessoTipo);
  if (!daScrivere.length) return prima.map((i) => i.name);
  try {
    await setInputs({ entity_id: entityId, inputs: Object.fromEntries(daScrivere.map((i) => [i.id, def[i.id]])) });
  } catch { return prima.map((i) => i.name); }
  await attendiCaricamento(entityId, attesa);
  return (await diversi()).map((i) => i.name);
}

// ── Verifica ─────────────────────────────────────────────────────────────────────────────────────

/** Il codice della versione sulla piattaforma: `{ code, version_number, motivo, passeggero }`, mai un'eccezione. */
async function codiceAtteso(versionId, api) {
  if (typeof api?.versionCode !== 'function') return { code: null, version_number: null, motivo: 'la piattaforma non dà il codice' };
  try {
    const r = await api.versionCode(versionId);
    const code = normalizzaCodice(r?.code) || null;
    return { code, version_number: r?.version_number ?? null, passeggero: !!r?.passeggero, motivo: code ? null : (r?.motivo || 'il codice sulla piattaforma è vuoto') };
  } catch (e) {
    // Del rifiuto basta lo stato: il messaggio porta con se' il corpo intero della risposta.
    const http = /HTTP \d+/.exec(e.message)?.[0];
    return { code: null, version_number: null, passeggero: codiceGuasto(e) !== 'platform_rejected', motivo: `la piattaforma non ha dato il codice: ${http ?? String(e.message).slice(0, 160)}` };
  }
}

/**
 * Il codice sul grafico e' quello della versione? `ok: null` quando uno dei due non si legge: non e'
 * un guasto, e chi chiama prosegue con un avviso. Il codice non esce mai di qui.
 */
export async function verificaVersione({ entity_id, version_id }, { api, evaluate = realEvaluate } = {}) {
  const { script_id, tv_version } = await leggiIdentita(entity_id, evaluate);
  const esito = (ok, atteso, motivo) => ({
    ok, script_id, tv_version,
    atteso: { version_id, version_number: atteso?.version_number ?? null },
    trovato: { script_id, tv_version },
    ...(motivo && { motivo }),
  });
  if (!script_id || !tv_version) return esito(null, null, 'TradingView non dice quale script e quale versione sono sul grafico');
  const atteso = await codiceAtteso(version_id, api);
  if (!atteso.code) return esito(null, atteso, atteso.motivo);
  const letto = await leggiSorgente(script_id, tv_version, evaluate);
  const trovato = normalizzaCodice(letto.source);
  if (!trovato) {
    return esito(null, atteso, letto.assente
      ? `TradingView non trova la versione ${tv_version} dello script`
      : `TradingView non dà il codice dello script: ${letto.motivo || 'codice vuoto'}`);
  }
  return esito(trovato === atteso.code, atteso);
}

/** `bt_check_version`: la verifica, sulla strategia indicata o sull'unica presente. Sola lettura. */
export async function controllaVersione({ entity_id = null, version_id }, deps = {}) {
  let id = entity_id;
  if (!id) {
    const studi = await elencoStudi(deps.evaluate ?? realEvaluate);
    if (!studi) throw new Error('Non riesco a leggere le strategie sul grafico: controlla che TradingView sia aperto su un grafico e riprova.');
    const strategie = studi.filter((s) => s.strategia);
    if (!strategie.length) throw new Error('Nessuna strategia sul grafico: aggiungila e riprova.');
    if (strategie.length > 1) {
      throw new Error(`Sul grafico ci sono ${strategie.length} strategie: passa entity_id di quella da controllare (${strategie.map((s) => `${s.name} = ${s.id}`).join(', ')}).`);
    }
    id = strategie[0].id;
  }
  return { success: true, entity_id: id, ...await verificaVersione({ entity_id: id, version_id }, deps) };
}

// ── Caricamento ──────────────────────────────────────────────────────────────────────────────────

/** La versione salvata col codice dato, dalla piu' nuova: `{ versione }` o `{ motivo, illeggibili }`. */
async function cercaVersione({ id: scriptId, ultima }, code, evaluate) {
  const fondo = Math.max(1, ultima - MAX_VERSIONI + 1);
  let illeggibili = 0;
  for (let n = ultima; n >= fondo; n--) {
    const versione = `${n}.0`;
    const r = await leggiSorgente(scriptId, versione, evaluate);
    if (r.motivo) illeggibili += 1;
    else if (normalizzaCodice(r.source) === code) return { versione };
  }
  return {
    illeggibili,
    motivo: `nessuna delle ultime ${ultima - fondo + 1} versioni salvate su TradingView ha quel codice`,
  };
}

/**
 * Lo script salvato che ha il codice dato: `{ script_id, versione }` o `{ motivo, assente? }`. `assente`: si
 * e' letto tutto e non c'e'; senza, un'altra volta si puo' trovare. Si parte da `scriptId`, quello sul
 * grafico; di lui e di quelli col nome della strategia si guardano tutte le versioni, degli altri solo
 * l'ultima: il nome dello script e' libero.
 */
async function cercaScript(nome, scriptId, code, evaluate) {
  const salvati = await scriptSalvati(evaluate);
  if (!salvati) return { motivo: 'l\'elenco degli script salvati su TradingView non si legge' };
  const atteso = String(nome ?? '').trim().toLowerCase();
  const nomeDi = (s) => s.nomi.find((n) => n.trim()) ?? s.id;
  const suo = (s) => s.id === scriptId || s.nomi.some((n) => n.trim().toLowerCase() === atteso);
  let illeggibili = 0;
  let motivo = 'nessuno degli script salvati in questo account TradingView ha quel codice';
  for (const s of salvati.filter(suo).sort((a, b) => (b.id === scriptId) - (a.id === scriptId))) {
    const { versione, illeggibili: n, motivo: perche } = await cercaVersione(s, code, evaluate);
    illeggibili += n;
    if (s.id === scriptId) motivo = `${perche}, e nemmeno gli altri script salvati`;
    if (versione) return { script_id: s.id, script_name: nomeDi(s), versione };
  }
  for (const s of salvati.filter((x) => !suo(x))) {
    const versione = `${s.ultima}.0`;
    const r = await leggiSorgente(s.id, versione, evaluate);
    if (r.motivo) illeggibili += 1;
    else if (normalizzaCodice(r.source) === code) return { script_id: s.id, script_name: nomeDi(s), versione };
  }
  return illeggibili ? { motivo: `${motivo} (${illeggibili} codici non si sono potuti leggere)` } : { motivo, assente: true };
}

/**
 * Mette sul grafico la versione salvata che ha il codice di `version_id`, al posto di `entity_id`.
 * La vecchia si toglie solo quando la nuova e' provata: a ogni guasto si toglie la nuova e la
 * vecchia resta. Lo studio nuovo ha un id NUOVO e parte dai default.
 *
 * `mantieni_proprieta`: le Proprieta' (capitale, commissioni, size…) dello studio vecchio passano al
 * nuovo. Serve a chi non le scrive da se': `bt_grind` misura con quelle che trova sul grafico. Passano
 * tutte o non si carica. Da uno studio in errore non passano mai: possono leggersi e essere sbagliate
 * (visto dal vivo: capitale 1, commissione 2). Restano quelle del codice, con `proprieta_default`.
 * Nello stesso caso si controllano anche gli input di logica (`riportaAiDefault`): quelli rimasti diversi
 * dal codice tornano in `input_diversi`. bt_apply li scrive da se', quindi li' non si guardano.
 *
 * Senza `entity_id` (nessuna strategia sul grafico) non c'e' niente da sostituire: lo script si cerca col
 * codice fra quelli salvati, partendo da `nome`, e le Proprieta' sono quelle del codice.
 *
 * `riferimento`: la richiesta di backtest letta prima del carico, per il segno «report da provare».
 *
 * @returns {Promise<{ok: true, entity_id, script_id, script_name, tv_version, version_number, proprieta_default?, input_diversi?} | {ok: false, motivo, assente?, definitivo?, rimedio?, guasto?}>}
 *   `assente`: il codice cercato non e' fra i salvati. `definitivo`: il codice di una causa che riprovando non
 *   cambia. `rimedio`: cosa fare, quando non e' quello generale. Senza nessuno dei due e' un guasto di passaggio; `guasto` e' il suo codice, se la colpa e' della piattaforma.
 */
export async function caricaVersione({ script_id = null, nome = null, version_id, entity_id = null, mantieni_proprieta = false, riferimento = null }, deps = {}) {
  const {
    api, evaluate = realEvaluate, setInputs = realSetInputs, sleep = realSleep, now = () => performance.now(),
    timeoutMs = 45000, readDeepState = () => realReadDeepState({ evaluate }),
  } = deps;
  const no = (motivo) => ({ ok: false, motivo });
  const mettila = (n) => `metti tu la versione ${n} dello script al posto della strategia sul grafico, controlla le Proprietà (capitale, commissioni, size) e rilancia`;
  const attesa = { evaluate, sleep, now, timeoutMs };

  const atteso = await codiceAtteso(version_id, api);
  if (!atteso.code) {
    return { ...no(atteso.motivo), ...(atteso.passeggero ? { guasto: 'platform_unreachable' } : {
      definitivo: 'version_code_unavailable',
      rimedio: 'Cosa fare: apri la versione su Pine Algos e controlla che abbia un codice e che questo utente lo possa vedere',
    }) };
  }

  const nomeSulGrafico = async () => (await elencoStudi(evaluate))?.find((s) => s.id === entity_id)?.name;
  const cercata = await cercaScript(nome ?? await nomeSulGrafico(), script_id, atteso.code, evaluate);
  const { versione } = cercata;
  if (!versione) return { ...no(cercata.motivo), ...(cercata.assente && { assente: true }) };
  script_id = cercata.script_id;

  // Si legge dopo la ricerca, che puo' durare: intanto una persona puo' aver cambiato il grafico.
  // L'elenco di prima serve a riconoscere cio' che si e' aggiunto anche quando TradingView non ne
  // restituisce l'id: senza, un doppione potrebbe restare sul grafico.
  const prima = await elencoStudi(evaluate);
  if (!prima) return no('non riesco a leggere gli studi sul grafico');
  const idPrima = new Set(prima.map((s) => s.id));
  if (entity_id && !idPrima.has(entity_id)) return no('la strategia da sostituire non è più sul grafico');

  let nuovo = null;
  let toltaLaVecchia = false; // chiesto di toglierla: da qui puo' sparire in qualunque momento
  const presenti = async () => { const l = await elencoStudi(evaluate); return l && new Set(l.map((s) => s.id)); };
  /** Una causa che riprovando non cambia: la versione stessa non va bene. */
  const rifiuta = async (codice, perche, rimedio) => ({ ...await annulla(perche), definitivo: codice, rimedio: `Cosa fare: ${rimedio}` });
  const annulla = async (perche) => {
    // Senza la prova che la vecchia c'e' ancora non si toglie la nuova: resterebbe un grafico vuoto.
    if (toltaLaVecchia) {
      const ora = await presenti();
      if (!ora) return no(`${perche}; non riesco a rileggere gli studi: controlla sul grafico che ci sia una sola copia della strategia`);
      if (!ora.has(entity_id)) {
        return no(perche + (ora.has(nuovo)
          ? '; la strategia di prima non c\'è più: sul grafico è rimasta la copia appena aggiunta'
          : '; sul grafico non c\'è più nessuna delle due: rimetti la strategia a mano'));
      }
    }
    // Si toglie solo cio' che e' di sicuro nostro: nel frattempo una persona puo' aver aggiunto un indicatore.
    // Senza l'id (l'inserimento non ha mai risposto) lo dice lo script dello studio, che puo' tardare un po'.
    const comparsi = async () => ((await elencoStudi(evaluate)) || []).filter((s) => !idPrima.has(s.id));
    let ignoti = [];
    let daTogliere = [nuovo];
    if (!nuovo) {
      const limite = now() + 3000;
      let visti = await comparsi();
      while (visti.some((s) => !s.script_id) && now() < limite) { await sleep(250); visti = await comparsi(); }
      ignoti = visti.filter((s) => !s.script_id);
      daTogliere = visti.filter((s) => s.script_id === script_id).map((s) => s.id);
    }
    for (const id of daTogliere) await togliStudio(id, evaluate);
    const rimasti = daTogliere.length ? (await comparsi()).filter((s) => daTogliere.includes(s.id)) : [];
    // La vecchia puo' andarsene proprio adesso, dopo la rilettura: allora si dice.
    const ora = toltaLaVecchia ? await presenti() : null;
    return no(perche
      + (rimasti.length ? '; attenzione: sul grafico è rimasta anche la copia appena aggiunta, toglila a mano' : '')
      + (ignoti.length ? '; attenzione: sul grafico è comparso uno studio che non riconosco: se è la strategia, toglilo a mano' : '')
      + (ora && !ora.has(entity_id) && !rimasti.length ? '; attenzione: sul grafico non c\'è più nemmeno la strategia di prima, rimettila a mano' : ''));
  };

  let proprietaDefault = !entity_id;
  let inputDiversi = [];
  try {
    let proprieta = null;
    if (entity_id && mantieni_proprieta) {
      const letta = await leggiProprieta(entity_id, evaluate);
      // Subito dopo "Can't parse pine" lo studio si dichiara ancora sano e da' valori sbagliati (visto
      // dal vivo il 21/12/2026): lo dice solo il tester.
      const tester = await readDeepState();
      proprietaDefault = !(await readStudyStatus(entity_id, { evaluate })).ok
        || (tester?.status === 3 && studioCorrotto(tester.error));
      if (!proprietaDefault) {
        // Vuote senza un errore: lo studio non si legge o non c'e' piu'. Non e' un permesso a usare quelle del codice.
        if (letta.vuota) return { ...no('non riesco a leggere le Proprietà della strategia sul grafico'), rimedio: mettila(versione) };
        proprieta = letta.proprieta;
        const nonLette = Object.values(proprieta).filter((p) => p.value === null).map((p) => p.name);
        if (nonLette.length) return { ...no(`non riesco a leggere queste Proprietà della strategia sul grafico: ${nonLette.join(', ')}`), rimedio: mettila(versione) };
      }
    }

    const ins = await inserisciStudio(script_id, versione, riferimento, evaluate, timeoutMs);
    if (!ins.id) return await annulla(`TradingView non ha caricato la versione ${versione} (${ins.motivo})`);
    nuovo = ins.id;

    // Con una chiave che non riconosce TradingView carica l'ultima versione senza dirlo.
    const letta = await leggiIdentita(nuovo, evaluate);
    if (letta.script_id !== script_id || letta.tv_version !== versione) {
      const perche = `chiesta la versione ${versione}, TradingView ha caricato la ${letta.tv_version ?? '?'}`;
      return await (letta.script_id && letta.tv_version ? rifiuta('version_mismatch', perche, 'ricarica la pagina di TradingView e rilancia') : annulla(perche));
    }
    if (!await attendiCaricamento(nuovo, attesa)) return await annulla(`la versione ${versione} non ha finito di caricarsi`);

    if (proprieta) {
      const { resolved, unresolved } = resolveInputKeys(await readInputsInfo(nuovo, { evaluate }), proprieta);
      if (unresolved.length) {
        return await rifiuta('version_mismatch', `la versione ${versione} non ha queste Proprietà della strategia sul grafico: ${unresolved.map((k) => proprieta[k]?.name ?? k).join(', ')}`, mettila(versione));
      }
      const applicate = async () => readbackMatches(resolved, await readInputValues(nuovo, { evaluate }));
      if (!await applicate()) {
        await setInputs({ entity_id: nuovo, inputs: resolved });
        if (!await attendiCaricamento(nuovo, attesa) || !await applicate()) {
          return await annulla(`le Proprietà della strategia non sono passate alla versione ${versione}`);
        }
      }
    }
    if (mantieni_proprieta) inputDiversi = await riportaAiDefault(nuovo, { evaluate, setInputs, attesa });
    const stato = await readStudyStatus(nuovo, { evaluate });
    if (!stato.ok) return await rifiuta('study_runtime_error', `la versione ${versione} è in errore su TradingView: "${stato.error || 'errore di runtime'}"`, 'correggi il codice, salva una versione nuova su TradingView e su Pine Algos e lancia con quella');

    if (entity_id) {
      toltaLaVecchia = true;
      await togliStudio(entity_id, evaluate);
    }
    // Puo' sparire un attimo dopo. La prova e' l'elenco degli studi: uno studio che non si legge non e'
    // uno studio tolto.
    const limite = now() + 3000;
    for (;;) {
      const ora = await presenti();
      if (ora && !ora.has(entity_id) && ora.has(nuovo)) break;
      if (now() >= limite) return await annulla(ora?.has(entity_id) ? 'la strategia di prima non si è tolta dal grafico' : 'il cambio di versione non è confermato');
      await sleep(250);
    }
  } catch (e) {
    return annulla(`errore durante il cambio: ${e.message}`);
  }
  return {
    ok: true, entity_id: nuovo, script_id, script_name: cercata.script_name, tv_version: versione, version_number: atteso.version_number,
    ...(proprietaDefault && { proprieta_default: true }),
    ...(inputDiversi.length && { input_diversi: inputDiversi }),
  };
}

// ── Il passo comune di bt_apply e bt_grind ───────────────────────────────────────────────────────

/**
 * I passi a mano quando la versione giusta non si riesce a mettere. In uno script NUOVO: incollare in
 * quello della strategia lo sovrascriverebbe. Il nome dello script e' libero: i controlli guardano il
 * codice, e la strategia si cerca col titolo scritto nel codice.
 */
export const rimedioVersione = (numero) => `Cosa fare: apri la ${numero} nella pagina della strategia su Pine Algos e copiane il codice; su TradingView crea uno script nuovo nell'Editor Pine, incollalo lì e aggiungilo al grafico (non nello script della strategia, che verrebbe sovrascritto; il nome con cui lo salvi non conta), poi togli dal grafico la strategia che c'era prima`;

export const avvisoNonVerificata = (numero, motivo) => `Non ho potuto verificare che sul grafico ci sia la ${numero} (${motivo || 'codice non leggibile'}): proseguo`;

/** Un guasto che sembra di passaggio puo' non passare mai: il rimedio a mano si dice comunque. */
export const seSiRipete = (rimedio) => `Se si ripete: ${rimedio.replace(/^Cosa fare: /, '')}`;

/**
 * Il fermo di una campagna di ricerca: la versione giusta non si carica da soli, perche' partirebbe con
 * altre Proprieta' e altri input. Lo stesso testo per bt_phase e bt_grind.
 *
 * @param {string} esito  cosa e' rimasto com'era
 * @param {string} poi    la fine della frase, dopo le Proprieta' da rimettere
 */
export const fermoCampagna = (numero, esito, poi) => `La campagna è della ${numero}, sul grafico c'è un altro codice. ${esito}. `
  + `${rimedioVersione(numero)}. La versione appena messa parte dai valori del codice: rimetti le Proprietà della campagna (capitale, commissioni, size)${poi}.`;

/**
 * Verifica la versione e, se sul grafico ce n'e' un'altra, mette quella giusta.
 *
 * @param {string} o.soggetto  chi pretende la versione, col verbo: «Il backtest è»
 * @param {number|null} [o.riferimento]  la richiesta di backtest letta prima, per il report da provare
 * @param {string} [o.fermo]    solo verifica: con un altro codice non si carica niente e questo e' l'errore
 * @returns {Promise<{entity_id: string, avviso?: string, caricata?: object, errore?: string, guasto?: string}>}
 *   `guasto`: il codice di `errore`, quando non e' una versione sbagliata (`version_mismatch`).
 *   `entity_id` e' quello da usare da qui in poi: cambia quando si carica una versione.
 */
export async function portaVersione({ entity_id, versione, soggetto, mantieni_proprieta = false, fermo = null, riferimento = null }, deps = {}) {
  const { api, nota = async () => {}, verificaVersione: verifica = verificaVersione, caricaVersione: carica = caricaVersione } = deps;
  const numero = versione.version_number;
  const v = await verifica({ entity_id, version_id: versione.id }, { api });
  if (v.ok === true) return { entity_id };
  if (v.ok !== false) {
    const avviso = avvisoNonVerificata(numero, v.motivo);
    await nota(avviso);
    return { entity_id, avviso };
  }
  if (fermo) return { entity_id, errore: fermo };
  const diversa = `${soggetto} della ${numero}, sul grafico c'è un altro codice`;
  await nota(`${diversa}: cerco la ${numero} fra le versioni salvate su TradingView`);
  const c = await carica({ script_id: v.script_id, version_id: versione.id, entity_id, mantieni_proprieta, riferimento }, { api });
  if (!c.ok && !c.assente && !c.definitivo) {
    return { entity_id, guasto: c.guasto ?? 'version_not_loaded', errore: `${diversa}. Non sono riuscito a mettere la ${numero}: ${c.motivo}. ${seSiRipete(c.rimedio ?? rimedioVersione(numero))}` };
  }
  if (!c.ok) {
    return { entity_id, ...(c.definitivo === 'version_code_unavailable' && { guasto: c.definitivo }), errore: `${diversa}. Non sono riuscito a mettere la ${numero}: ${c.motivo}. ${c.assente ? `${rimedioVersione(numero)}; poi rilancia` : c.rimedio}.` };
  }
  const altroScript = !!c.script_id && c.script_id !== v.script_id;
  await nota(`Sul grafico adesso c'è la ${numero} (versione ${c.tv_version} su TradingView${altroScript ? `, dallo script «${c.script_name}»` : ''}) al posto della versione ${v.tv_version}`
    + (c.proprieta_default ? '. Quella di prima era in errore: le Proprietà (capitale, commissioni, size) sono quelle scritte nel codice, controllale' : '')
    + (c.input_diversi?.length ? `. Attenzione, questi input hanno valori diversi da quelli del codice: ${c.input_diversi.join(', ')}` : ''));
  return {
    entity_id: c.entity_id,
    caricata: { version_number: numero, tv_version: c.tv_version, tv_version_prima: v.tv_version, entity_id: c.entity_id, ...(altroScript && { script_id: c.script_id }), ...(c.proprieta_default && { proprieta_default: true }), ...(c.input_diversi?.length && { input_diversi: c.input_diversi }) },
  };
}
