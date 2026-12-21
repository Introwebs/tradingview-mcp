/**
 * Core Pine Script logic — shared between MCP tools and CLI.
 * All functions accept plain options objects and return plain JS objects.
 * They throw on error (callers catch and format).
 */
import { evaluate, evaluateAsync, getClient } from '../connection.js';
import { trovaServizio } from './tvServizi.js';

// ── Monaco finder (injected into TV page) ──
//
// TradingView keeps previously-opened Pine editor instances alive but detached
// (0x0, offsetParent null). The old finder returned env.editor.getEditors()[0],
// which after the first script switch is one of those ghosts. Every read then
// returned another script's code and every write landed where nobody could see
// it — while Ctrl+S kept saving the VISIBLE buffer under the VISIBLE identity.
// That mismatch is how unrelated scripts got overwritten. Always resolve the
// visible instance.
export const FIND_MONACO = `
  (function findMonacoEditor() {
    var containers = document.querySelectorAll('.monaco-editor.pine-editor-monaco');
    var env = null;
    for (var ci = 0; ci < containers.length && !env; ci++) {
      var el = containers[ci];
      var fiberKey;
      for (var i = 0; i < 20; i++) {
        if (!el) break;
        fiberKey = Object.keys(el).find(function(k) { return k.indexOf('__reactFiber$') === 0; });
        if (fiberKey) break;
        el = el.parentElement;
      }
      if (!fiberKey) continue;
      var current = el[fiberKey];
      for (var d = 0; d < 15; d++) {
        if (!current) break;
        if (current.memoizedProps && current.memoizedProps.value && current.memoizedProps.value.monacoEnv) {
          var candidate = current.memoizedProps.value.monacoEnv;
          if (candidate.editor && typeof candidate.editor.getEditors === 'function') { env = candidate; break; }
        }
        current = current.return;
      }
    }
    if (!env) return null;
    var editors = env.editor.getEditors();
    var best = null, bestArea = 0;
    for (var e = 0; e < editors.length; e++) {
      var node = editors[e].getDomNode();
      if (!node || node.offsetParent === null) continue;
      var area = node.offsetWidth * node.offsetHeight;
      if (area > bestArea) { best = editors[e]; bestArea = area; }
    }
    if (!best) return null;
    return { editor: best, env: env };
  })()
`;

// ── Script identity (injected into TV page) ──
//
// The editor buffer alone says nothing about WHICH saved script a write will
// land on. TradingView keeps that identity in the Pine editor's React state;
// this reads it, scoped to the visible editor. Returns null when the buffer is
// a brand-new unsaved script (no identity yet) — which is precisely the state
// in which a save cannot overwrite anything.
export const FIND_IDENTITY = `
  (function findScriptIdentity() {
    var containers = document.querySelectorAll('.monaco-editor.pine-editor-monaco');
    var target = null;
    for (var i = 0; i < containers.length; i++) {
      var n = containers[i];
      if (n.offsetParent !== null && n.offsetWidth > 0 && n.offsetHeight > 0) { target = n; break; }
    }
    if (!target) return null;
    var el = target, fiberKey;
    for (var j = 0; j < 20; j++) {
      if (!el) break;
      fiberKey = Object.keys(el).find(function(k) { return k.indexOf('__reactFiber$') === 0; });
      if (fiberKey) break;
      el = el.parentElement;
    }
    if (!fiberKey) return null;
    var current = el[fiberKey], level = 0;
    while (current && level < 80) {
      var hook = current.memoizedState, guard = 0;
      while (hook && guard < 60) {
        try {
          var v = hook.memoizedState;
          if (v && v.current && v.current.value && typeof v.current.value.scriptIdPart === 'string') {
            var s = v.current.value;
            return {
              script_id: s.scriptIdPart,
              name: s.scriptName || null,
              title: s.scriptTitle || null,
              version: s.version || null,
              pine_version: s.pineVersion || null,
            };
          }
        } catch (e) {}
        hook = hook.next; guard++;
      }
      current = current.return; level++;
    }
    return null;
  })()
`;

// Save button state doubles as the dirty flag: TradingView tags it `saved-…` when the buffer
// matches the cloud copy and `unsaved-…` when it does not. Si confronta il PREFISSO del token di
// classe: "unsaved-" contiene "saved-", e un indexOf lo dava sempre per pulito (verificato dal vivo).
// true = modificato, false = pulito, null = bottone assente o classe sconosciuta (stato ignoto).
export const FIND_DIRTY = `
  (function() {
    var b = document.querySelector('[data-qa-id="pine-script-save-button"]');
    if (!b) return null;
    var t = String(b.className || '').split(/\\s+/);
    for (var i = 0; i < t.length; i++) if (t[i].indexOf('unsaved-') === 0) return true;
    for (var j = 0; j < t.length; j++) if (t[j].indexOf('saved-') === 0) return false;
    return null;
  })()
`;

/**
 * Forma confrontabile di uno script nuovo, o null se non ha l'intestazione dei modelli di TradingView.
 * Toglie solo cio' che TradingView cambia da se': le due righe di commento iniziali (licenza e autore),
 * il numero di //@version, il titolo (tradotto), i fine riga e gli spazi in coda. Tutto il resto conta.
 * Gira anche nella pagina: deve restare autonoma.
 */
function normalizzaModello(testo) {
  const righe = String(testo).replace(/\r\n?/g, '\n').split('\n').map((r) => r.replace(/[ \t]+$/, ''));
  if (!/^\/\/.*mozilla\.org\/MPL/.test(righe[0]) || !/^\/\/ ©/.test(righe[1] || '')) return null;
  return righe.slice(2).join('\n').replace(/\n+$/, '')
    .replace(/^\/\/@version=\d+$/m, '//@version=N')
    .replace(/^(strategy|library|indicator)\("[^"\\\n]*"/m, '$1("T"');
}

// I modelli di «Crea nuovo», letti dal vivo. Se TradingView li cambia, uno script nuovo torna a
// risultare "modificato": si rifiuta una volta di troppo, non si perde nulla.
const INTESTAZIONE = '// https://mozilla.org/MPL/2.0/\n// ©\n';
const MODELLI = [
  `
//@version=6
strategy("T", overlay=true, fill_orders_on_standard_ohlc = true)

longCondition = ta.crossover(ta.sma(close, 14), ta.sma(close, 28))
if (longCondition)
    strategy.entry("My Long Entry Id", strategy.long)

shortCondition = ta.crossunder(ta.sma(close, 14), ta.sma(close, 28))
if (shortCondition)
    strategy.entry("My Short Entry Id", strategy.short)
`,
  `
//@version=6

// @description TODO: add library description here
library("T")

// @function TODO: add function description here
// @param x TODO: add parameter x description here
// @returns TODO: add what function returns
export fun(float x) =>
\t//TODO : add function body and return value here
\tx
`,
  `
//@version=6
indicator("T")
plot(close)
`,
].map((m) => normalizzaModello(INTESTAZIONE + m));

/**
 * Ci sono modifiche che si perderebbero cambiando script o chiudendo l'editor? Come FIND_DIRTY, ma uno
 * script nuovo mai toccato (modello intatto o editor vuoto, senza identita') vale false: TradingView lo
 * segna `unsaved-` appena creato, e chi chiede "posso cambiare?" resterebbe bloccato per sempre.
 * NON serve a provare un salvataggio: per quello resta FIND_DIRTY.
 */
export const FIND_MODIFICHE = `
  (function() {
    var sporco = ${FIND_DIRTY};
    if (sporco !== true || ${FIND_IDENTITY} !== null) return sporco;
    var m = ${FIND_MONACO};
    if (!m) return sporco;
    var testo = m.editor.getValue();
    if (typeof testo !== 'string') return sporco;
    if (testo.trim() === '') return false;
    return ${JSON.stringify(MODELLI)}.indexOf((${normalizzaModello.toString()})(testo)) === -1;
  })()
`;

/** Perche' non si cambia script, e cosa deve fare la persona. `stato`: true = modifiche, null = ignoto. */
function motivoRifiuto(stato, identita) {
  const quale = identita ? ` su "${identita.name}" (${identita.script_id})` : '';
  if (stato !== true) {
    return `Non so se l'editor ha modifiche non salvate${quale}. In TradingView controlla l'editor, salva o scarta le modifiche oppure apri un tuo script, e riprova.`;
  }
  return identita
    ? `L'editor ha modifiche non salvate${quale}. In TradingView salvale o scartale e riprova.`
    : 'L\'editor ha modifiche non salvate in uno script nuovo, mai salvato. In TradingView salvalo con un nome o scartalo e riprova.';
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

/** Dipendenze vere; i test ne passano di finte per non toccare mai TradingView. */
const REALI = { evaluate, evaluateAsync, sleep, now: () => Date.now() };

/** Polls an injected expression until `ok` accepts the value, or the deadline passes. */
async function waitFor(expression, ok, { timeoutMs = 8000, intervalMs = 200 } = {}, deps = REALI) {
  const deadline = deps.now() + timeoutMs;
  let last = null;
  for (;;) {
    last = await deps.evaluate(expression);
    if (ok(last)) return last;
    if (deps.now() >= deadline) return last;
    await deps.sleep(intervalMs);
  }
}

// ── Finestra "Salvare lo script prima di cambiare?" ──
//
// TradingView la apre quando si cambia script, a volte anche se il testo e' tornato uguale al modello
// (visto dal vivo), e aspetta. Resta sopra a tutto anche chiudendo l'editor. Si riconosce dai `name`
// dei pulsanti, uguali in ogni lingua; altri avvisi usano lo stesso `data-name`, quindi servono entrambi.
const FINESTRE_SALVARE = `
  Array.prototype.filter.call(document.querySelectorAll('[data-name="warning-dialog"]'), function(d) {
    return d.offsetWidth > 0 && d.querySelector('button[name="dontSave"]') && d.querySelector('button[name="cancel"]');
  })
`;
const CONTA_FINESTRE = `(function() { var f = ${FINESTRE_SALVARE}; return f.length; })()`;

// «Annulla» non perde nulla: il contenuto dell'editor resta com'e'. Restituisce quante ce n'erano.
const ANNULLA_FINESTRA = `
  (function() {
    var f = ${FINESTRE_SALVARE};
    if (f.length === 1) f[0].querySelector('button[name="cancel"]').click();
    return f.length;
  })()
`;

// Risposta alla finestra aperta da un NOSTRO cambio di script. Contenuto riletto e clic stanno nella
// stessa valutazione: «Non salvare» solo se non c'e' nulla da perdere. A ogni finestra si risponde una
// volta: mentre sparisce, l'editor sta gia' caricando e il suo stato non dice piu' nulla.
const RISPONDI_FINESTRA = `
  (function() {
    var viste = (window.__paFinestreViste = window.__paFinestreViste || new WeakSet());
    var f = ${FINESTRE_SALVARE};
    if (f.length > 1) return { quante: f.length };
    if (!f.length || viste.has(f[0])) return null;
    viste.add(f[0]);
    var modifiche = ${FIND_MODIFICHE};
    f[0].querySelector(modifiche === false ? 'button[name="dontSave"]' : 'button[name="cancel"]').click();
    return modifiche === false ? null : { rifiuto: true, modifiche: modifiche };
  })()
`;

const troppeFinestre = (n) => `In TradingView ci sono ${n} finestre che chiedono se salvare lo script: non ne tocco nessuna. Rispondi tu e riprova.`;

/**
 * Chiude con «Annulla» la finestra rimasta aperta da un'operazione precedente.
 * Restituisce null se la pagina e' libera, altrimenti la frase che dice cosa la occupa.
 */
export async function chiudiFinestraRimasta({ evaluate: valuta, sleep: attendi }) {
  const n = await valuta(ANNULLA_FINESTRA);
  if (typeof n !== 'number' || n < 1) return null;
  if (n > 1) return troppeFinestre(n);
  for (let i = 0; i < 10; i++) {
    if (await valuta(CONTA_FINESTRE) === 0) return null;
    await attendi(200);
  }
  return 'In TradingView è aperta una finestra che chiede se salvare lo script e non si chiude. Rispondi tu e riprova.';
}

/** Come waitFor, dopo un nostro cambio di script: a ogni giro risponde prima all'eventuale finestra. */
function attendiCambio(expression, ok, opzioni, deps, identita) {
  const valuta = async (e) => {
    const r = await deps.evaluate(RISPONDI_FINESTRA);
    if (r?.quante) throw new Error(troppeFinestre(r.quante));
    if (r?.rifiuto) throw new Error(motivoRifiuto(r.modifiche, identita));
    return deps.evaluate(e);
  };
  return waitFor(expression, ok, opzioni, { ...deps, evaluate: valuta });
}

/** Il cambio di script e' concluso solo se la finestra e' sparita. */
async function pretendiFinestraSparita(deps) {
  const n = await waitFor(CONTA_FINESTRE, (v) => v === 0, { timeoutMs: 2000 }, deps);
  if (n !== 0) throw new Error('TradingView chiede ancora se salvare lo script: cambio non riuscito.');
}

/** Esegue un cambio di script; se fallisce non lascia la finestra aperta per chi viene dopo. */
async function senzaLasciareFinestre(deps, cambio) {
  try {
    return await cambio();
  } catch (err) {
    try { await deps.evaluate(ANNULLA_FINESTRA); } catch { /* vale l'errore di partenza */ }
    throw err;
  }
}

/** Reads the identity of the script the visible editor currently points at. */
export async function getIdentity(deps = REALI) {
  await richiediEditor(deps);

  const identity = await deps.evaluate(FIND_IDENTITY);
  const dirty = await deps.evaluate(FIND_MODIFICHE);

  return {
    success: true,
    // null identity = brand-new unsaved script; a save here creates, never overwrites.
    identity: identity || null,
    is_new_unsaved: identity === null,
    has_unsaved_changes: dirty,
  };
}

// ── Apertura dell'editor ──

// Le parentesi servono: FIND_MONACO inizia con un a capo, e `return` da solo su una riga restituisce
// undefined. Per questo la vecchia attesa non vedeva mai l'editor aperto.
const EDITOR_PRONTO = `(function() { return (${FIND_MONACO} !== null); })()`;

const EDITOR_NON_APERTO = 'Non riesco ad aprire l\'editor Pine. In TradingView apri il menu Prodotti, metti la stella a «Editor Pine» e riprova.';

// Il servizio interno di TradingView apre l'editor anche se nella barra non c'e' il pulsante.
// `open` puo' restituire una promise: un suo rifiuto si vede dall'editor che non si apre.
const chiamaOpen = (argomento) => `
  var p = svc.open(${JSON.stringify(argomento)});
  if (p && typeof p.catch === 'function') p.catch(function() {});
  return true;
`;

// Il pulsante c'e' solo se «Editor Pine» ha la stella nel menu Prodotti. E' un interruttore: se nel
// frattempo l'editor si e' aperto non va premuto, lo richiuderebbe. true = non serve altro.
const PREMI_PULSANTE = `
  (function() {
    if (${FIND_MONACO} !== null) return true;
    var bwb = window.TradingView && window.TradingView.bottomWidgetBar;
    if (bwb) {
      if (typeof bwb.activateScriptEditorTab === 'function') bwb.activateScriptEditorTab();
      else if (typeof bwb.showWidget === 'function') bwb.showWidget('pine-editor');
    }
    var btn = document.querySelector('[data-name="pine-dialog-button"]')
      || document.querySelector('[aria-label="Pine"]');
    if (!btn) return false;
    btn.click();
    return true;
  })()
`;

// Ultima risorsa, l'unica che passa dai testi (italiano e inglese): per il menu Prodotti non
// conosciamo un appiglio indipendente dalla lingua. Prima di premere «Prodotti» si segna cio' che e'
// gia' visibile: la voce si cerca solo fra gli elementi comparsi dopo, cioe' nel menu aperto.
const VOCI = '[role="menuitem"], [data-role="menuitem"], [role="row"], a, button, [role="button"]';
const premiVoce = (selettore, testi, { segna = false } = {}) => `
  (function() {
    if (${FIND_MONACO} !== null) return true;
    var testi = ${JSON.stringify(testi)};
    var nodi = document.querySelectorAll(${JSON.stringify(selettore)});
    for (var i = 0; i < nodi.length; i++) {
      var n = nodi[i];
      if (n.offsetParent === null) continue;
      if (${!segna} && window.__paPrimaDelMenu && window.__paPrimaDelMenu.has(n)) continue;
      var t = String(n.textContent || '').trim(), a = n.getAttribute('aria-label') || '';
      if (testi.indexOf(t) === -1 && testi.indexOf(a) === -1) continue;
      if (${segna}) {
        window.__paPrimaDelMenu = new WeakSet();
        var tutti = document.querySelectorAll(${JSON.stringify(VOCI)});
        for (var j = 0; j < tutti.length; j++) if (tutti[j].offsetParent !== null) window.__paPrimaDelMenu.add(tutti[j]);
      }
      n.click();
      return true;
    }
    return false;
  })()
`;
const PREMI_PRODOTTI = premiVoce('button, [role="button"]', ['Prodotti', 'Products'], { segna: true });
const PREMI_EDITOR_PINE = premiVoce(VOCI, ['Editor Pine', 'Pine Editor']);

/** Fa comparire l'editor: servizio interno, poi pulsante, poi menu Prodotti. In tutto circa 10 s. */
async function mostraEditor(deps) {
  const scadenza = deps.now() + 10000;
  const attendi = (timeoutMs) => waitFor(EDITOR_PRONTO, (v) => v === true, { timeoutMs }, deps);

  const servizio = await trovaServizio(deps.evaluate, 'pine.editor-api', chiamaOpen({ openSourceId: 'study_menu' }));
  if (servizio.trovato && await attendi(4000)) return true;

  if (!(await deps.evaluate(PREMI_PULSANTE)) && await deps.evaluate(PREMI_PRODOTTI)) {
    const voce = await waitFor(PREMI_EDITOR_PINE, (v) => v === true, { timeoutMs: 2000 }, deps);
    if (!voce) await deps.evaluate(PREMI_PRODOTTI); // richiude il menu: Esc non chiude nulla
  }
  return await attendi(Math.max(0, scadenza - deps.now())) === true;
}

/**
 * Attende che l'editor abbia finito di caricare lo script. Appena compare, l'identita' e' null e il
 * pulsante Salva risulta "pulito" anche se sta arrivando uno script (visto dal vivo): prima si aspetta
 * l'identita' (circa 2 s: uno script mai salvato non ne ha), poi si legge lo stato delle modifiche,
 * valido solo se due letture di fila coincidono. `modifiche` null = non si e' capito.
 */
async function attendiCaricamento(deps) {
  const leggi = async () => ({ identita: await deps.evaluate(FIND_IDENTITY), modifiche: await deps.evaluate(FIND_MODIFICHE) });
  await waitFor(FIND_IDENTITY, (v) => !!v, { timeoutMs: 2000 }, deps);

  const scadenza = deps.now() + 3000;
  let prima = await leggi();
  for (;;) {
    await deps.sleep(500);
    const ora = await leggi();
    const uguali = ora.modifiche === prima.modifiche && ora.identita?.script_id === prima.identita?.script_id;
    if (uguali && typeof ora.modifiche === 'boolean') return ora;
    if (deps.now() >= scadenza) return { identita: ora.identita, modifiche: null };
    prima = ora;
  }
}

/**
 * Apre l'editor se serve e, se lo ha appena aperto, attende che lo script sia caricato.
 * Con `stato` restituisce anche identita' e modifiche; li' un editor gia' aperto ma senza identita'
 * viene atteso allo stesso modo, perche' "visibile" non vuol dire "ha finito di caricare".
 */
async function apriEditor(deps, { stato = false } = {}) {
  const occupata = await chiudiFinestraRimasta(deps);
  if (occupata) throw new Error(occupata);

  const giaAperto = await deps.evaluate(EDITOR_PRONTO);
  if (!giaAperto && !(await mostraEditor(deps))) return { aperto: false };
  if (giaAperto && !stato) return { aperto: true };

  if (giaAperto) {
    const identita = await deps.evaluate(FIND_IDENTITY);
    if (identita) {
      const modifiche = await waitFor(FIND_MODIFICHE, (v) => typeof v === 'boolean', { timeoutMs: 2000 }, deps);
      return { aperto: true, appenaAperto: false, identita, modifiche };
    }
  }
  return { aperto: true, appenaAperto: !giaAperto, ...(await attendiCaricamento(deps)) };
}

/** Apre l'editor Pine e attende che sia utilizzabile. true se lo e', false altrimenti. */
export async function ensurePineEditorOpen(deps = REALI) {
  return (await apriEditor(deps)).aperto;
}

/** Come apriEditor, ma se l'editor non si apre lancia e dice all'utente cosa fare. */
async function richiediEditor(deps = REALI, opzioni) {
  const r = await apriEditor(deps, opzioni);
  if (!r.aperto) throw new Error(EDITOR_NON_APERTO);
  return r;
}

// ── Pure / offline functions ──

export function analyze({ source }) {
  const lines = source.split('\n');
  const diagnostics = [];

  let isV6 = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('//@version=6')) { isV6 = true; break; }
    if (trimmed.startsWith('//@version=')) break;
    if (trimmed === '' || trimmed.startsWith('//')) continue;
    break;
  }

  const arrays = new Map();
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fromMatch = line.match(/(\w+)\s*=\s*array\.from\(([^)]*)\)/);
    if (fromMatch) {
      const name = fromMatch[1].trim();
      const args = fromMatch[2].trim();
      const size = args === '' ? 0 : args.split(',').length;
      arrays.set(name, { name, size, line: i + 1 });
      continue;
    }
    const newMatch = line.match(/(\w+)\s*=\s*array\.new(?:<\w+>|_\w+)\((\d+)?/);
    if (newMatch) {
      const name = newMatch[1].trim();
      const size = newMatch[2] !== undefined ? parseInt(newMatch[2], 10) : null;
      arrays.set(name, { name, size, line: i + 1 });
    }
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const pattern = /array\.(get|set)\(\s*(\w+)\s*,\s*(-?\d+)/g;
    let match;
    while ((match = pattern.exec(line)) !== null) {
      const method = match[1];
      const arrName = match[2];
      const idx = parseInt(match[3], 10);
      const info = arrays.get(arrName);
      if (!info || info.size === null) continue;
      if (idx < 0 || idx >= info.size) {
        diagnostics.push({
          line: i + 1, column: match.index + 1,
          message: `array.${method}(${arrName}, ${idx}) — index ${idx} out of bounds (array size is ${info.size})`,
          severity: 'error',
        });
      }
    }
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const firstLastPattern = /(\w+)\.(first|last)\(\)/g;
    let match;
    while ((match = firstLastPattern.exec(line)) !== null) {
      const arrName = match[1];
      if (arrName === 'array') continue;
      const info = arrays.get(arrName);
      if (info && info.size === 0) {
        diagnostics.push({
          line: i + 1, column: match.index + 1,
          message: `${arrName}.${match[2]}() called on possibly empty array (declared with size 0)`,
          severity: 'warning',
        });
      }
    }
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (trimmed.includes('strategy.entry') || trimmed.includes('strategy.close')) {
      let hasStrategyDecl = false;
      for (const l of lines) {
        if (l.trim().startsWith('strategy(')) { hasStrategyDecl = true; break; }
      }
      if (!hasStrategyDecl) {
        diagnostics.push({
          line: i + 1, column: 1,
          message: 'strategy.entry/close used but no strategy() declaration found — did you mean to use indicator()?',
          severity: 'error',
        });
        break;
      }
    }
  }

  if (!isV6 && source.includes('//@version=')) {
    const vMatch = source.match(/\/\/@version=(\d+)/);
    if (vMatch && parseInt(vMatch[1]) < 5) {
      diagnostics.push({
        line: 1, column: 1,
        message: `Script uses Pine v${vMatch[1]} — consider upgrading to v6 for latest features`,
        severity: 'info',
      });
    }
  }

  return {
    success: true,
    issue_count: diagnostics.length,
    diagnostics,
    note: diagnostics.length === 0 ? 'No static analysis issues found. Use pine_compile or pine_smart_compile for full server-side compilation check.' : undefined,
  };
}

export async function check({ source }) {
  const formData = new URLSearchParams();
  formData.append('source', source);

  const response = await fetch(
    'https://pine-facade.tradingview.com/pine-facade/translate_light?user_name=Guest&pine_id=00000000-0000-0000-0000-000000000000',
    {
      method: 'POST',
      headers: {
        'Accept': 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
        'Referer': 'https://www.tradingview.com/',
      },
      body: formData,
    }
  );

  if (!response.ok) {
    throw new Error(`TradingView API returned ${response.status}: ${response.statusText}`);
  }

  const result = await response.json();
  const errors = [];
  const warnings = [];
  const inner = result?.result;

  if (inner) {
    if (inner.errors2 && inner.errors2.length > 0) {
      for (const e of inner.errors2) {
        errors.push({
          line: e.start?.line, column: e.start?.column,
          end_line: e.end?.line, end_column: e.end?.column,
          message: e.message,
        });
      }
    }
    if (inner.warnings2 && inner.warnings2.length > 0) {
      for (const w of inner.warnings2) {
        warnings.push({ line: w.start?.line, column: w.start?.column, message: w.message });
      }
    }
  }

  if (result.error && typeof result.error === 'string') {
    errors.push({ message: result.error });
  }

  const compiled = errors.length === 0;
  return {
    success: true,
    compiled,
    error_count: errors.length,
    warning_count: warnings.length,
    errors: errors.length > 0 ? errors : undefined,
    warnings: warnings.length > 0 ? warnings : undefined,
    note: compiled ? 'Pine Script compiled successfully.' : undefined,
  };
}

// ── Functions requiring TradingView connection ──

export async function getSource(deps = REALI) {
  await richiediEditor(deps);

  const source = await deps.evaluate(`
    (function() {
      var m = ${FIND_MONACO};
      if (!m) return null;
      return m.editor.getValue();
    })()
  `);

  if (source === null || source === undefined) {
    throw new Error('Monaco editor found but getValue() returned null.');
  }

  // Every read carries the identity it came from, so callers can never mistake
  // one script's code for another's.
  const identity = await deps.evaluate(FIND_IDENTITY);

  return {
    success: true,
    source,
    line_count: source.split('\n').length,
    char_count: source.length,
    identity: identity || null,
    is_new_unsaved: identity === null,
  };
}

export async function setSource({ source, expect_script_id, expect_name }, deps = REALI) {
  await richiediEditor(deps);

  const identity = await deps.evaluate(FIND_IDENTITY);

  // Optional guard: refuse the write unless the buffer points where the caller
  // believes it does. Pass expect_script_id from pine_new/pine_open and a
  // silently-switched editor can no longer take the write.
  if (expect_script_id && (!identity || identity.script_id !== expect_script_id)) {
    throw new Error(
      `Identity mismatch: editor holds ${identity ? `"${identity.name}" (${identity.script_id})` : 'a new unsaved script'}, ` +
      `expected ${expect_script_id}. Refusing to write. Re-open the target script.`
    );
  }
  if (expect_name && (!identity || identity.name !== expect_name)) {
    throw new Error(
      `Identity mismatch: editor holds ${identity ? `"${identity.name}"` : 'a new unsaved script'}, ` +
      `expected "${expect_name}". Refusing to write.`
    );
  }

  const escaped = JSON.stringify(source);
  const set = await deps.evaluate(`
    (function() {
      var m = ${FIND_MONACO};
      if (!m) return false;
      m.editor.setValue(${escaped});
      return true;
    })()
  `);

  if (!set) throw new Error('Monaco found but setValue() failed.');

  // Read the buffer back: setValue() reporting true is not proof the visible
  // editor took the text.
  const written = await deps.evaluate(`
    (function() { var m = ${FIND_MONACO}; return m ? m.editor.getValue().length : -1; })()
  `);
  if (written !== source.length) {
    throw new Error(`Write did not land: editor holds ${written} chars, expected ${source.length}.`);
  }

  return {
    success: true,
    lines_set: source.split('\n').length,
    chars_set: written,
    identity: identity || null,
    is_new_unsaved: identity === null,
  };
}

export async function compile() {
  await richiediEditor();

  // data-qa-id is stable across UI languages. The old code matched English
  // button labels, so on a localized UI (it/de/fr/…) nothing matched at all.
  // Still no Save-button fallback: a compile must never turn into a cloud save
  // of whatever identity the buffer happens to hold.
  const clicked = await evaluate(`
    (function() {
      var b = document.querySelector('[data-qa-id="add-script-to-chart"]');
      if (b && !b.disabled) { b.click(); return b.getAttribute('title') || 'add-script-to-chart'; }
      return null;
    })()
  `);

  if (!clicked) {
    const c = await getClient();
    await c.Input.dispatchKeyEvent({ type: 'keyDown', modifiers: 2, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await c.Input.dispatchKeyEvent({ type: 'keyUp', key: 'Enter', code: 'Enter' });
  }

  await new Promise(r => setTimeout(r, 2000));
  return { success: true, button_clicked: clicked || 'keyboard_shortcut', source: 'dom_fallback' };
}

export async function getErrors() {
  await richiediEditor();

  const errors = await evaluate(`
    (function() {
      var m = ${FIND_MONACO};
      if (!m) return [];
      var model = m.editor.getModel();
      if (!model) return [];
      var markers = m.env.editor.getModelMarkers({ resource: model.uri });
      return markers.map(function(mk) {
        return { line: mk.startLineNumber, column: mk.startColumn, message: mk.message, severity: mk.severity };
      });
    })()
  `);

  return {
    success: true,
    has_errors: errors?.length > 0,
    error_count: errors?.length || 0,
    errors: errors || [],
  };
}

export async function save({ name, expect_script_id } = {}, deps = REALI) {
  await richiediEditor(deps);

  const before = await deps.evaluate(FIND_IDENTITY);

  if (expect_script_id && (!before || before.script_id !== expect_script_id)) {
    throw new Error(
      `Identity mismatch: editor holds ${before ? `"${before.name}" (${before.script_id})` : 'a new unsaved script'}, ` +
      `expected ${expect_script_id}. Refusing to save.`
    );
  }

  // The Pine editor's own Save button carries a stable data-qa-id, so this
  // works on any UI language. Ctrl+S stays as the fallback.
  const clicked = await deps.evaluate(`
    (function() {
      var b = document.querySelector('[data-qa-id="pine-script-save-button"]');
      if (!b || b.disabled) return false;
      b.click();
      return true;
    })()
  `);

  if (!clicked) {
    const c = await getClient();
    await c.Input.dispatchKeyEvent({ type: 'keyDown', modifiers: 2, key: 's', code: 'KeyS', windowsVirtualKeyCode: 83 });
    await c.Input.dispatchKeyEvent({ type: 'keyUp', key: 's', code: 'KeyS' });
  }

  // A brand-new script opens the "Save script" name dialog. Its input and
  // buttons are addressed by data-qa-id, not by English labels — the old
  // `text === 'Save'` match never fired on a localized UI.
  const dialogAppeared = await waitFor(
    `(function() { return !!document.querySelector('[class*="popupDialog-"] [data-qa-id="save-btn"]'); })()`,
    (v) => v === true,
    { timeoutMs: 2500, intervalMs: 150 },
    deps
  );

  let namedAs = null;
  if (dialogAppeared) {
    const escapedName = JSON.stringify(name || '');
    const dialogResult = await deps.evaluate(`
      (function() {
        var dlg = document.querySelector('[class*="popupDialog-"]');
        if (!dlg) return { ok: false, reason: 'dialog vanished' };
        var input = dlg.querySelector('[data-qa-id="ui-lib-Input-input"]');
        var btn = dlg.querySelector('[data-qa-id="save-btn"]');
        if (!btn) return { ok: false, reason: 'save button not found in dialog' };
        var wanted = ${escapedName};
        if (wanted && input) {
          var setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
          setter.call(input, wanted);
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.dispatchEvent(new Event('change', { bubbles: true }));
        }
        var finalName = input ? input.value : null;
        if (btn.disabled) return { ok: false, reason: 'save button disabled (invalid name?)', name: finalName };
        btn.click();
        return { ok: true, name: finalName };
      })()
    `);
    if (!dialogResult?.ok) {
      throw new Error(`Save dialog could not be completed: ${dialogResult?.reason || 'unknown'}`);
    }
    namedAs = dialogResult.name;
  }

  // Verify instead of asserting. Saved state = the Save button flips back to
  // `saved-…`; on top of that the identity must exist and, for a re-save, its
  // version must have moved.
  const stillDirty = await waitFor(FIND_DIRTY, (v) => v === false, { timeoutMs: 8000 }, deps);
  const after = await deps.evaluate(FIND_IDENTITY);

  if (!after) {
    throw new Error('Save did not complete: the editor still holds an unsaved script with no identity.');
  }
  if (stillDirty !== false) {
    throw new Error(`Save did not complete: the editor still reports unsaved changes for "${after.name}".`);
  }
  if (before && before.script_id !== after.script_id) {
    throw new Error(
      `Save landed on the wrong script: started on "${before.name}" (${before.script_id}), ` +
      `ended on "${after.name}" (${after.script_id}).`
    );
  }

  return {
    success: true,
    saved: true,
    script_id: after.script_id,
    name: after.name,
    version_before: before ? before.version : null,
    version_after: after.version,
    created: !before,
    named_via_dialog: namedAs,
  };
}

export async function getConsole() {
  await richiediEditor();

  const entries = await evaluate(`
    (function() {
      var results = [];
      var rows = document.querySelectorAll('[class*="consoleRow"], [class*="log-"], [class*="consoleLine"]');
      if (rows.length === 0) {
        var bottomArea = document.querySelector('[class*="layout__area--bottom"]')
          || document.querySelector('[class*="bottom-widgetbar-content"]');
        if (bottomArea) {
          rows = bottomArea.querySelectorAll('[class*="message"], [class*="log"], [class*="console"]');
        }
      }
      if (rows.length === 0) {
        var pinePanel = document.querySelector('.pine-editor-container')
          || document.querySelector('[class*="pine-editor"]')
          || document.querySelector('[class*="layout__area--bottom"]');
        if (pinePanel) {
          var allSpans = pinePanel.querySelectorAll('span, div');
          for (var s = 0; s < allSpans.length; s++) {
            var txt = allSpans[s].textContent.trim();
            if (/^\\d{2}:\\d{2}:\\d{2}/.test(txt) || /error|warning|info/i.test(allSpans[s].className)) {
              rows = Array.from(rows || []);
              rows.push(allSpans[s]);
            }
          }
        }
      }
      for (var i = 0; i < rows.length; i++) {
        var text = rows[i].textContent.trim();
        if (!text) continue;
        var ts = null;
        var tsMatch = text.match(/^(\\d{4}-\\d{2}-\\d{2}\\s+)?\\d{2}:\\d{2}:\\d{2}/);
        if (tsMatch) ts = tsMatch[0];
        var type = 'info';
        var cls = rows[i].className || '';
        if (/error/i.test(cls) || /error/i.test(text.substring(0, 30))) type = 'error';
        else if (/compil/i.test(text.substring(0, 40))) type = 'compile';
        else if (/warn/i.test(cls)) type = 'warning';
        results.push({ timestamp: ts, type: type, message: text });
      }
      return results;
    })()
  `);

  return { success: true, entries: entries || [], entry_count: entries?.length || 0 };
}

export async function smartCompile() {
  await richiediEditor();

  const studiesBefore = await evaluate(`
    (function() {
      try {
        var chart = window.TradingViewApi._activeChartWidgetWV.value();
        if (chart && typeof chart.getAllStudies === 'function') return chart.getAllStudies().length;
      } catch(e) {}
      return null;
    })()
  `);

  // Same locale-independent selector as compile(); no Save-button fallback.
  const buttonClicked = await evaluate(`
    (function() {
      var b = document.querySelector('[data-qa-id="add-script-to-chart"]');
      if (b && !b.disabled) { b.click(); return b.getAttribute('title') || 'add-script-to-chart'; }
      return null;
    })()
  `);

  if (!buttonClicked) {
    const c = await getClient();
    await c.Input.dispatchKeyEvent({ type: 'keyDown', modifiers: 2, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await c.Input.dispatchKeyEvent({ type: 'keyUp', key: 'Enter', code: 'Enter' });
  }

  await new Promise(r => setTimeout(r, 2500));

  const errors = await evaluate(`
    (function() {
      var m = ${FIND_MONACO};
      if (!m) return [];
      var model = m.editor.getModel();
      if (!model) return [];
      var markers = m.env.editor.getModelMarkers({ resource: model.uri });
      return markers.map(function(mk) {
        return { line: mk.startLineNumber, column: mk.startColumn, message: mk.message, severity: mk.severity };
      });
    })()
  `);

  const studiesAfter = await evaluate(`
    (function() {
      try {
        var chart = window.TradingViewApi._activeChartWidgetWV.value();
        if (chart && typeof chart.getAllStudies === 'function') return chart.getAllStudies().length;
      } catch(e) {}
      return null;
    })()
  `);

  const studyAdded = (studiesBefore !== null && studiesAfter !== null) ? studiesAfter > studiesBefore : null;

  return {
    success: true,
    button_clicked: buttonClicked || 'keyboard_shortcut',
    has_errors: errors?.length > 0,
    errors: errors || [],
    study_added: studyAdded,
  };
}

/**
 * Creates a genuinely new script through TradingView's own "Create new" menu.
 *
 * The previous implementation just pasted a template into the current buffer.
 * It created nothing and, crucially, left the editor's identity pointing at
 * whatever script was open — so the next save wrote a blank template over an
 * existing script. This drives the real UI instead, and the proof it worked is
 * that the editor ends up with NO identity (a brand-new unsaved script, which
 * by construction cannot overwrite anything). Pass `name` to save it right away
 * and get back the freshly minted script_id.
 */
export async function newScript(richiesta, deps = REALI) {
  return senzaLasciareFinestre(deps, () => creaScript(richiesta, deps));
}

async function creaScript({ type, name }, deps) {
  const { appenaAperto, identita: before, modifiche: dirtyBefore } = await richiediEditor(deps, { stato: true });
  if (dirtyBefore === true || (appenaAperto && dirtyBefore !== false)) {
    throw new Error(motivoRifiuto(dirtyBefore, before));
  }

  const opened = await deps.evaluate(`
    (function() {
      var b = document.querySelector('[data-qa-id="pine-script-title-button"]');
      if (!b) return false;
      b.click();
      return true;
    })()
  `);
  if (!opened) throw new Error('Pine editor script menu button not found.');

  // "Create new" is the only entry in that menu with a submenu — a structural
  // match, so it survives every UI language.
  const submenuId = await waitFor(
    `(function() {
       var items = document.querySelectorAll('[role="menuitem"]');
       for (var i = 0; i < items.length; i++) {
         if (items[i].getAttribute('aria-haspopup') === 'menu') {
           items[i].dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
           items[i].click();
           return items[i].getAttribute('aria-controls') || '';
         }
       }
       return null;
     })()`,
    (v) => typeof v === 'string',
    { timeoutMs: 4000, intervalMs: 150 },
    deps
  );
  if (typeof submenuId !== 'string') {
    await deps.evaluate(`(function(){ document.body.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true})); })()`);
    throw new Error('"Create new" submenu not found in the Pine editor script menu.');
  }

  // Submenu order is fixed: indicator, strategy, library, built-in.
  const typeIndex = { indicator: 0, strategy: 1, library: 2 };
  const index = typeIndex[type];
  if (index === undefined) throw new Error(`Unknown script type "${type}".`);

  const picked = await waitFor(
    `(function() {
       var menu = ${JSON.stringify(submenuId)} ? document.getElementById(${JSON.stringify(submenuId)}) : null;
       if (!menu) return { ok: false, reason: 'submenu container not rendered yet' };
       var items = menu.querySelectorAll('[role="menuitem"]');
       if (items.length < 3) return { ok: false, reason: 'submenu has ' + items.length + ' entries, expected at least 3' };
       items[${index}].click();
       return { ok: true, label: items[${index}].textContent.trim() };
     })()`,
    (v) => v && v.ok === true,
    { timeoutMs: 4000, intervalMs: 150 },
    deps
  );
  if (!picked?.ok) throw new Error(`Could not pick "${type}" from the Create-new submenu: ${picked?.reason || 'unknown'}`);

  // A real new script has no identity yet. That is the anchor: not the template
  // text (which is localized — "Il mio script" on an Italian UI, so matching
  // `indicator("My script")` never worked).
  let identityAfter = await attendiCambio(FIND_IDENTITY, (v) => v === null, { timeoutMs: 6000 }, deps, before);
  // Se l'identita' mancava gia' prima, "null" non prova nulla: poteva essere uno script ancora in
  // caricamento. Si resta a guardare qualche secondo che non ne compaia una.
  if (before === null && identityAfter === null) {
    identityAfter = await attendiCambio(FIND_IDENTITY, (v) => v !== null, { timeoutMs: 3000 }, deps, before);
  }
  await pretendiFinestraSparita(deps);
  if (identityAfter !== null) {
    throw new Error(
      `Create-new did not take: the editor still points at "${identityAfter.name}" (${identityAfter.script_id}). ` +
      'Aborting before anything can be written over it.'
    );
  }

  const template = await deps.evaluate(`(function() { var m = ${FIND_MONACO}; return m ? m.editor.getValue() : null; })()`);
  // Stesso caso: senza un'identita' di partenza serve anche il modello del tipo chiesto nell'editor.
  if (before === null && !new RegExp(`^\\s*${type}\\s*\\(`, 'm').test(template || '')) {
    throw new Error(`Create-new did not take: the editor does not hold a new ${type} template.`);
  }

  if (!name) {
    return {
      success: true,
      type,
      created: true,
      saved: false,
      identity: null,
      is_new_unsaved: true,
      template,
      note: 'New unsaved script. Call pine_save with a name to persist it; it cannot overwrite anything in this state.',
    };
  }

  const saved = await save({ name }, deps);
  if (!saved.created) {
    throw new Error(`Create-new did not take: the save landed on the existing script "${saved.name}" (${saved.script_id}).`);
  }
  return {
    success: true,
    type,
    created: true,
    saved: true,
    script_id: saved.script_id,
    name: saved.name,
    version: saved.version_after,
    template,
  };
}

/** `"nome"`, col titolo quando e' diverso. */
const conTitolo = (x) => `"${x.name}"${x.title && x.title !== x.name ? ` [titolo "${x.title}"]` : ''}`;

/**
 * Lo script salvato con esattamente quell'id, nome o titolo. Nessuno o piu' d'uno: errore, mai una
 * scelta. `ignoraMaiuscole`: se nulla corrisponde esattamente, riprova senza distinguere le maiuscole.
 */
async function trovaScriptSalvato(name, deps, { ignoraMaiuscole = false } = {}) {
  const { scripts, error } = await listScripts(deps);
  if (error) throw new Error(`Non riesco a leggere l'elenco degli script salvati: ${error}`);

  const perId = scripts.find((x) => x.id === name);
  if (perId) return perId;

  // Mai corrispondenze parziali: un prefisso apriva lo script sbagliato.
  const cerca = (norma) => {
    const uguale = (v) => typeof v === 'string' && (norma(v) === norma(name) || norma(v.trim()) === norma(name));
    return scripts.filter((x) => x.id && (uguale(x.name) || uguale(x.title)));
  };
  let trovati = cerca((v) => v);
  if (!trovati.length && ignoraMaiuscole) trovati = cerca((v) => v.toLowerCase());

  if (trovati.length > 1) {
    throw new Error(`Più script salvati corrispondono a "${name}": ${trovati.map((x) => `${conTitolo(x)} (${x.id})`).join(', ')}. Al posto del nome passa l'id di quello giusto.`);
  }
  if (!trovati.length) {
    throw new Error(`Nessuno script salvato si chiama esattamente "${name}". Script salvati (${scripts.length}): ${scripts.map(conTitolo).join(', ')}`);
  }
  return trovati[0];
}

/** Ripiego senza servizio interno: la finestra «Apri script» dell'editor, cercando il nome salvato. */
async function apriDallaFinestra(name, deps, before) {
  const menuOpened = await deps.evaluate(`
    (function() {
      var b = document.querySelector('[data-qa-id="pine-script-title-button"]');
      if (!b) return false;
      b.click();
      return true;
    })()
  `);
  if (!menuOpened) throw new Error('Pine editor script menu button not found.');

  // "Open script…" is the last plain entry of that menu (the only submenu entry
  // is "Create new"), so no English label is involved.
  const dialogOpened = await waitFor(
    `(function() {
       var items = document.querySelectorAll('[role="menuitem"]');
       var plain = [];
       for (var i = 0; i < items.length; i++) {
         if (items[i].getAttribute('aria-haspopup') !== 'menu') plain.push(items[i]);
       }
       if (!plain.length) return false;
       plain[plain.length - 1].click();
       return true;
     })()`,
    (v) => v === true,
    { timeoutMs: 4000, intervalMs: 150 },
    deps
  );
  if (dialogOpened !== true) throw new Error('"Open script" entry not found in the Pine editor script menu.');

  const picked = await attendiCambio(
    `(function() {
       var rows = document.querySelectorAll('[class*="itemRow-"]');
       if (!rows.length) return { ok: false, reason: 'elenco non ancora disegnato' };
       var wanted = ${JSON.stringify(name.trim())};
       var exact = [];
       for (var i = 0; i < rows.length; i++) {
         var t = rows[i].querySelector('[class*="titleText-"]');
         if (t && t.textContent.trim() === wanted) exact.push(rows[i]);
       }
       if (exact.length === 1) {
         var hit = exact[0].querySelector('[class*="itemInfo-"]') || exact[0];
         hit.click();
         return { ok: true };
       }
       if (exact.length > 1) return { ok: false, reason: exact.length + ' righe con lo stesso nome' };
       return { ok: false, reason: 'non compare fra le righe visibili della finestra «Apri script»' };
     })()`,
    (v) => v && v.ok === true,
    { timeoutMs: 8000, intervalMs: 250 },
    deps,
    before
  );

  if (!picked?.ok) {
    await deps.evaluate(`
      (function() {
        var c = document.querySelector('[data-qa-id="close"]');
        if (c) c.click();
      })()
    `);
    throw new Error(`Non riesco ad aprire "${name}": ${picked?.reason || 'motivo sconosciuto'}.`);
  }
}

/**
 * Apre davvero uno script salvato nell'editor, per id, e verifica che l'editor punti a quello.
 *
 * The old implementation fetched the source over pine-facade and pasted it into
 * the buffer. That reads like an open but is not one: the editor's identity
 * stayed on the previously-open script, so open → edit → save wrote the new
 * code over the OLD script. It also matched names by substring, so a prefix
 * could silently select the wrong one.
 *
 * Oggi: nome o titolo esatto nell'elenco di pine-facade → id e ultima versione → servizio interno
 * di TradingView (o, se manca, la finestra «Apri script») → controllo dell'identita' per id.
 */
export async function openScript(richiesta, deps = REALI) {
  return senzaLasciareFinestre(deps, () => apriScript(richiesta, deps));
}

async function apriScript({ name }, deps) {
  const script = await trovaScriptSalvato(name, deps);
  if (!script.version) throw new Error(`TradingView non indica la versione di "${script.name}" (${script.id}): non lo apro.`);

  // Prima si apre l'editor com'era: solo cosi' si vede se contiene modifiche non salvate. Se non si
  // apre ci si ferma qui, perche' una bozza in sospeso non si vedrebbe.
  const { identita: before, modifiche } = await richiediEditor(deps, { stato: true });

  const rifiuta = (stato) => { throw new Error(motivoRifiuto(stato, before)); };
  if (modifiche === true) rifiuta(true);

  const esito = async (after, source, extra = {}) => {
    const testo = await waitFor(
      `(function() { var m = ${FIND_MONACO}; return m ? m.editor.getValue() : null; })()`,
      (v) => typeof v === 'string' && v !== '', { timeoutMs: 2000 }, deps
    );
    return {
      success: true,
      opened: true,
      name: after.name,
      script_id: after.script_id,
      version: after.version,
      lines: typeof testo === 'string' ? testo.split('\n').length : null,
      previous: before ? { name: before.name, script_id: before.script_id } : null,
      source,
      ...extra,
    };
  };

  // Gia' aperto: non si tocca nulla, quindi non serve nemmeno sapere se e' modificato.
  if (before && before.script_id === script.id) {
    const vecchia = parseFloat(before.version) < parseFloat(script.version);
    return esito(before, 'already_open', {
      already_open: true,
      ...(vecchia ? {
        latest_version: script.version,
        nota: `Nell'editor c'è la versione ${before.version}, ma l'ultima salvata è la ${script.version}.`,
      } : {}),
    });
  }

  // Stato ignoto: con modifiche in sospeso non si sa cosa fa open(), quindi non si rischia.
  if (modifiche !== false) rifiuta(modifiche);

  // Le modifiche si ricontrollano nella stessa valutazione che apre: fra le due non passa nulla.
  const r = await trovaServizio(deps.evaluate, 'pine.editor-api', `
    var modifiche = ${FIND_MODIFICHE};
    if (modifiche !== false) return { rifiuto: true, modifiche: modifiche };
    ${chiamaOpen({ scriptInfo: { script: { scriptIdPart: script.id, version: String(script.version) } }, openSourceId: 'study_menu' })}
  `);
  if (r.valore?.rifiuto) rifiuta(r.valore.modifiche);
  if (!r.trovato) await apriDallaFinestra(script.name, deps, before);

  // The identity must actually be the requested script — this is the check the
  // whole anti-overwrite protocol rests on.
  const after = await attendiCambio(FIND_IDENTITY, (v) => !!v && v.script_id === script.id, { timeoutMs: 10000, intervalMs: 250 }, deps, before);
  if (!after || after.script_id !== script.id) {
    throw new Error(
      `Apertura non riuscita: l'editor punta a ${after ? `"${after.name}" (${after.script_id})` : 'nessuno script salvato'}, ` +
      `non a "${script.name}" (${script.id}).`
    );
  }
  await pretendiFinestraSparita(deps);
  return esito(after, r.trovato ? 'pine_service' : 'editor_ui');
}

/**
 * Legge il codice di uno script salvato da pine-facade, SENZA toccare l'editor. Nome o titolo esatto,
 * altrimenti senza distinguere le maiuscole; oppure id. Piu' corrispondenze: errore.
 */
export async function readScriptSource({ name }, deps = REALI) {
  const script = await trovaScriptSalvato(name, deps, { ignoraMaiuscole: true });
  const version = script.version || 1;

  const result = await deps.evaluateAsync(`
    fetch('https://pine-facade.tradingview.com/pine-facade/get/' + ${JSON.stringify(script.id)} + '/' + ${JSON.stringify(version)}, { credentials: 'include' })
      .then(function(r) { return r.json(); })
      .then(function(data) { return { source: data.source || '' }; })
      .catch(function(e) { return { error: e.message }; })
  `);
  if (result?.error) throw new Error(result.error);
  if (!result?.source) throw new Error(`Script source is empty: "${script.name}" (${script.id}).`);

  return {
    success: true,
    name: script.name,
    script_id: script.id,
    version,
    source: result.source,
    lines: result.source.split('\n').length,
    read_via: 'pine_facade',
    editor_untouched: true,
  };
}

export async function listScripts(deps = REALI) {
  const scripts = await deps.evaluateAsync(`
    fetch('https://pine-facade.tradingview.com/pine-facade/list/?filter=saved', { credentials: 'include' })
      .then(function(r) { return r.json(); })
      .then(function(data) {
        if (!Array.isArray(data)) return {scripts: [], error: 'Unexpected response from pine-facade'};
        return {
          scripts: data.map(function(s) {
            return {
              id: s.scriptIdPart || null,
              name: s.scriptName || s.scriptTitle || 'Untitled',
              title: s.scriptTitle || null,
              version: s.version || null,
              modified: s.modified || null,
            };
          })
        };
      })
      .catch(function(e) { return {scripts: [], error: e.message}; })
  `);

  return {
    success: true,
    scripts: scripts?.scripts || [],
    count: scripts?.scripts?.length || 0,
    source: 'internal_api',
    error: scripts?.error,
  };
}
