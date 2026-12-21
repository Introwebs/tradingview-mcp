/**
 * Regression tests for the Pine editor targeting logic.
 *
 * TradingView keeps previously-opened Monaco instances alive but detached.
 * getEditors()[0] is frequently one of those ghosts, and the old finder took it
 * blindly: reads returned another script's code, writes vanished, and Ctrl+S
 * saved the VISIBLE buffer under the VISIBLE identity — which is how unrelated
 * scripts got overwritten. These tests run the injected snippets against a fake
 * DOM so that behaviour can never come back.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import {
  FIND_MONACO, FIND_IDENTITY, ensurePineEditorOpen, openScript, getIdentity, getSource, setSource, newScript,
  readScriptSource, save, FIND_DIRTY, FIND_MODIFICHE,
} from '../src/core/pine.js';
import { preparaTradingView } from '../src/core/btPronto.js';

// Modelli veri degli script nuovi, letti dal vivo (interfaccia italiana).
const MODELLI = JSON.parse(readFileSync(new URL('./fixtures/modelli_pine.json', import.meta.url), 'utf8'));

const FIBER_KEY = '__reactFiber$fake123';

/** A Monaco editor stub whose DOM node has the given visibility/geometry. */
function makeEditor(id, { visible, width = 800, height = 600 } = {}) {
  const node = {
    offsetParent: visible ? {} : null,
    offsetWidth: visible ? width : 0,
    offsetHeight: visible ? height : 0,
  };
  return { id, getDomNode: () => node, getValue: () => `source of ${id}` };
}

/**
 * Builds a sandbox with `count` `.monaco-editor.pine-editor-monaco` containers,
 * a React fiber carrying monacoEnv, and optionally a hook chain holding the
 * script identity.
 */
function makeSandbox({ editors, identity = null, containerVisibility = [true] }) {
  const env = { editor: { getEditors: () => editors } };

  const identityHook = identity
    ? { memoizedState: { current: { value: identity } }, next: null }
    : { memoizedState: { some: 'unrelated hook' }, next: null };

  // The fiber the container resolves to; its parent carries the identity hook.
  const parentFiber = { memoizedProps: null, memoizedState: identityHook, return: null };
  const fiber = {
    memoizedProps: { value: { monacoEnv: env } },
    memoizedState: null,
    return: parentFiber,
  };

  const containers = containerVisibility.map((visible) => {
    const el = {
      offsetParent: visible ? {} : null,
      offsetWidth: visible ? 900 : 0,
      offsetHeight: visible ? 700 : 0,
      parentElement: null,
    };
    el[FIBER_KEY] = fiber;
    return el;
  });

  return vm.createContext({
    document: {
      querySelectorAll: (sel) =>
        sel === '.monaco-editor.pine-editor-monaco' ? containers : [],
      querySelector: () => null,
    },
    Object,
  });
}

describe('FIND_MONACO — never targets a hidden ghost editor', () => {
  test('picks the visible editor even when the ghost comes first', () => {
    const ghost = makeEditor('ghost', { visible: false });
    const real = makeEditor('real', { visible: true });
    const sandbox = makeSandbox({ editors: [ghost, real] });

    const result = vm.runInContext(FIND_MONACO, sandbox);

    assert.ok(result, 'expected an editor to be resolved');
    assert.strictEqual(result.editor.id, 'real');
  });

  test('returns null when every editor is detached, instead of guessing', () => {
    const sandbox = makeSandbox({
      editors: [makeEditor('ghost1', { visible: false }), makeEditor('ghost2', { visible: false })],
    });

    assert.strictEqual(vm.runInContext(FIND_MONACO, sandbox), null);
  });

  test('picks the largest when several editors are visible (split view)', () => {
    const small = makeEditor('small', { visible: true, width: 300, height: 200 });
    const large = makeEditor('large', { visible: true, width: 1200, height: 800 });
    const sandbox = makeSandbox({ editors: [small, large] });

    assert.strictEqual(vm.runInContext(FIND_MONACO, sandbox).editor.id, 'large');
  });

  test('returns null when the Pine editor is not on the page at all', () => {
    const sandbox = vm.createContext({
      document: { querySelectorAll: () => [], querySelector: () => null },
      Object,
    });

    assert.strictEqual(vm.runInContext(FIND_MONACO, sandbox), null);
  });
});

describe('FIND_IDENTITY — reports where a write would land', () => {
  test('reads the identity of the script behind the visible editor', () => {
    const sandbox = makeSandbox({
      editors: [makeEditor('real', { visible: true })],
      identity: {
        scriptIdPart: 'USER;abc123',
        scriptName: '[NEW]_Forex_Sessions_v1',
        scriptTitle: 'Forex Sessions',
        version: '2.0',
        pineVersion: 6,
      },
    });

    // Round-trip through JSON: the snippet builds its object inside the vm
    // context, so it does not share this realm's Object.prototype.
    const identity = JSON.parse(JSON.stringify(vm.runInContext(FIND_IDENTITY, sandbox)));

    assert.deepStrictEqual(identity, {
      script_id: 'USER;abc123',
      name: '[NEW]_Forex_Sessions_v1',
      title: 'Forex Sessions',
      version: '2.0',
      pine_version: 6,
    });
  });

  test('returns null for a brand-new unsaved script — the state that cannot overwrite', () => {
    const sandbox = makeSandbox({
      editors: [makeEditor('real', { visible: true })],
      identity: null,
    });

    assert.strictEqual(vm.runInContext(FIND_IDENTITY, sandbox), null);
  });

  test('ignores hidden containers when resolving the identity', () => {
    const sandbox = makeSandbox({
      editors: [makeEditor('real', { visible: true })],
      identity: { scriptIdPart: 'USER;xyz', scriptName: 'Visible One', scriptTitle: 'Visible One', version: '1.0', pineVersion: 6 },
      containerVisibility: [false, true],
    });

    assert.strictEqual(vm.runInContext(FIND_IDENTITY, sandbox).script_id, 'USER;xyz');
  });
});

// ── Apertura dell'editor e di uno script ──

const SCRIPT = [
  { scriptIdPart: 'USER;vwap', scriptName: 'VWAP New York 15m', scriptTitle: 'VWAP New York 15m Strategy', version: '3.0' },
  { scriptIdPart: 'USER;orb', scriptName: 'ORB', scriptTitle: 'ORB Titolo', version: '7.0' },
  { scriptIdPart: 'USER;lib', scriptName: 'LibUtili', scriptTitle: 'LibUtili', version: '2.0' },
];

/**
 * Pagina finta di TradingView in cui girano gli snippet veri: stato dell'editor in `s`, eventi in
 * `log`. L'orologio e' finto: `sleep` lo fa avanzare.
 * `tardi` = { identita, identitaA, sporcoA }: dopo l'apertura l'editor carica con ritardo (ms), come
 * dal vivo: identita' null e pulsante Salva "pulito" finche' lo script non arriva.
 * `chiede` = {}: prima di cambiare script TradingView apre "Salvare lo script prima di cambiare?".
 * `chiede.appare` gira quando compare; `chiede.sorda`: «Non salvare» non ha effetto; `chiede.resta`:
 * ms in cui la finestra resta ancora visibile dopo la risposta; `chiede.quante`: quante ne compaiono.
 */
function pagina({
  aperto = false, identita = null, classe = 'x saved-abc', servizio = true, senzaScript = true,
  pulsante = false, menu = false, finestra = true, scripts = SCRIPT, erroreElenco = false,
  apre = (rif) => rif.scriptIdPart, tardi = null, crea = true, estranei = false,
  codice = 'riga 1\nriga 2', salva = 'ok', chiede = null,
} = {}) {
  const s = { aperto, identita, classe, righe: false, vociMenu: false, menuProdotti: false };
  const log = [];
  const aperture = [];
  let t = 0;
  let apertoA = null;
  const testo = { v: codice };
  const finestre = [];
  // Finestra di avviso come nel DOM vero: `nomi` sono i `name` dei pulsanti.
  const mostraFinestra = (azione = () => {}, nomi = ['save', 'dontSave', 'cancel']) => {
    const via = () => {
      f.chiusaA = t + (chiede?.resta || 0);
    };
    const premi = {
      save: () => log.push('salva'),
      dontSave: () => { log.push('nonSalvare'); if (!chiede?.sorda) { azione(); via(); } },
      cancel: () => { log.push('annulla'); via(); },
    };
    const f = {
      get offsetWidth() { return f.chiusaA != null && t >= f.chiusaA ? 0 : 400; },
      querySelector: (sel) => {
        const nome = /^button\[name="(\w+)"\]$/.exec(sel)?.[1];
        return nomi.includes(nome) ? { click: premi[nome] } : null;
      },
    };
    finestre.push(f);
  };
  const aperte = () => finestre.filter((f) => f.offsetWidth > 0).length;
  const cambia = (azione) => {
    if (!chiede) return azione();
    for (let i = 0; i < (chiede.quante || 1); i++) mostraFinestra(azione);
    chiede.appare?.({ s, testo });
  };

  const identitaDi = (id) => {
    const x = scripts.find((y) => y.scriptIdPart === id);
    return x ? { ...x, pineVersion: 6 } : null;
  };
  const apri = (evento) => { log.push(evento); s.aperto = true; apertoA = t; if (tardi) s.identita = null; };
  const carica = () => {
    if (!tardi || apertoA === null) return;
    if (t - apertoA >= tardi.identitaA) s.identita = tardi.identita;
    if (tardi.sporcoA != null && t - apertoA >= tardi.sporcoA) s.classe = 'x unsaved-abc';
  };
  const visibile = { offsetParent: {}, offsetWidth: 900, offsetHeight: 700 };

  const svc = {
    open(arg) {
      aperture.push(JSON.parse(JSON.stringify(arg || {})));
      const rif = arg?.scriptInfo?.script;
      if (!rif) {
        if (!senzaScript) return;
        apri('servizio');
        return;
      }
      log.push(`servizio:${rif.scriptIdPart}@${rif.version}`);
      const id = apre(rif);
      if (id) cambia(() => { apertoA = null; s.aperto = true; s.identita = identitaDi(id); s.classe = 'x saved-abc'; });
    },
  };
  const layout = { closeSidePanel: (n) => { log.push(`chiuso:${n}`); s.aperto = false; } };
  const moduli = servizio ? {
    d: { src: 'createServiceDescriptor)("pine.editor-api")', exports: { X: { svc } } },
    l: { src: 'createServiceDescriptor)("PageLayoutService")', exports: { X: { svc: layout } } },
    s: { src: '{serviceOrNull:()=>f}', exports: { serviceOrNull: (x) => x.svc } },
  } : {};
  const q = (id) => moduli[id].exports;
  q.m = Object.fromEntries(Object.entries(moduli).map(([id, m]) => [id, new Function(`/* ${m.src} */`)]));

  const editor = { getDomNode: () => visibile, getValue: () => testo.v, setValue: (v) => { log.push('scrittura'); testo.v = v; } };
  const contenitore = () => ({
    ...visibile,
    parentElement: null,
    [FIBER_KEY]: {
      memoizedProps: { value: { monacoEnv: { editor: { getEditors: () => [editor] } } } },
      memoizedState: null,
      return: {
        memoizedProps: null,
        memoizedState: { memoizedState: s.identita ? { current: { value: s.identita } } : {}, next: null },
        return: null,
      },
    },
  });
  const nodo = (testo, click, attr = {}) => ({
    ...visibile, textContent: testo, click, dispatchEvent() {}, getAttribute: (k) => attr[k] ?? null,
  });
  const voci = [nodo('Pine Logs', () => log.push('logs')), nodo('Editor Pine', () => apri('voce'))];
  const estraneo = nodo('Editor Pine', () => log.push('estraneo'));
  const vociCrea = ['indicator', 'strategy', 'library'].map((tipo) => nodo(tipo, () => {
    log.push(`crea:${tipo}`);
    if (crea) cambia(() => { apertoA = null; s.identita = null; s.classe = 'x unsaved-abc'; testo.v = MODELLI[tipo]; });
  }));
  const bottoneProdotti = nodo('Prodotti', () => { log.push('prodotti'); s.menuProdotti = !s.menuProdotti; });

  const document = {
    querySelector(sel) {
      if (sel.includes('popupDialog-')) {
        if (!s.dialogo) return null;
        const conferma = nodo('Salva', () => {
          log.push('salvato');
          s.dialogo = false;
          if (salva !== 'niente') s.identita = { ...VWAP, scriptIdPart: 'USER;nuovo', scriptName: 'Nuovo' };
          if (salva === 'ok') s.classe = 'x saved-abc';
        });
        return { querySelector: (k) => (k.includes('save-btn') ? conferma : null) };
      }
      if (sel.includes('pine-script-save-button')) {
        return s.aperto && s.classe !== null ? { className: s.classe, click: () => { s.dialogo = !s.identita; } } : null;
      }
      if (sel.includes('pine-dialog-button')) return pulsante ? nodo('', () => apri('pulsante')) : null;
      if (sel.includes('pine-script-title-button')) return s.aperto ? nodo('', () => { s.vociMenu = true; }) : null;
      return null;
    },
    querySelectorAll(sel) {
      if (sel === '[data-name="warning-dialog"]') return finestre;
      if (sel === '.monaco-editor.pine-editor-monaco') return s.aperto ? [contenitore()] : [];
      if (sel.includes('itemRow-')) {
        if (!s.righe) return [];
        return scripts.map((x) => ({
          querySelector: (k) => (k.includes('titleText-')
            ? { textContent: x.scriptName }
            : { click: () => { log.push(`finestra:${x.scriptIdPart}`); cambia(() => { s.identita = identitaDi(x.scriptIdPart); s.classe = 'x saved-abc'; }); } }),
        }));
      }
      if (sel === '[role="menuitem"]') {
        return s.vociMenu ? [nodo('Crea', () => {}, { 'aria-haspopup': 'menu', 'aria-controls': 'sotto' }), nodo('Apri', () => { s.righe = finestra; })] : [];
      }
      if (sel.includes('button') || sel.includes('menuitem')) {
        const n = estranei ? [estraneo] : [];
        if (menu) n.push(bottoneProdotti);
        if (s.menuProdotti) n.push(...voci);
        return n;
      }
      return [];
    },
    getElementById: (id) => (id === 'sotto' ? { querySelectorAll: () => vociCrea } : null),
  };

  const ctx = vm.createContext({
    window: { webpackChunktradingview: { push: (a) => a[2](q) } },
    document,
    MouseEvent: class {},
    fetch: async (url) => ({
      json: async () => {
        if (url.includes('/get/')) { log.push(url.split('/get/')[1]); return { source: 'a\nb' }; }
        return erroreElenco ? { detail: 'no' } : scripts;
      },
    }),
  });
  const evaluate = async (e) => {
    carica();
    const v = await vm.runInContext(e, ctx);
    return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
  };
  return {
    s, log, aperture, testo, mostraFinestra, aperte,
    deps: { evaluate, evaluateAsync: evaluate, sleep: async (ms) => { t += ms; }, now: () => t },
    tempo: () => t,
  };
}

const VWAP = { ...SCRIPT[0], pineVersion: 6 };
const ORB = { ...SCRIPT[1], pineVersion: 6 };
const LIB = { ...SCRIPT[2], pineVersion: 6 };

describe('ensurePineEditorOpen — servizio interno, poi pulsante, poi menu Prodotti', () => {
  test('editor gia\' aperto: non tocca nulla', async () => {
    const p = pagina({ aperto: true });
    assert.equal(await ensurePineEditorOpen(p.deps), true);
    assert.deepEqual(p.log, []);
  });

  test('pulsante assente e servizio presente: editor aperto', async () => {
    const p = pagina();
    assert.equal(await ensurePineEditorOpen(p.deps), true);
    assert.deepEqual(p.log, ['servizio']);
  });

  test('servizio assente: pulsante, senza passare dal menu', async () => {
    const p = pagina({ servizio: false, pulsante: true, menu: true });
    assert.equal(await ensurePineEditorOpen(p.deps), true);
    assert.deepEqual(p.log, ['pulsante']);
  });

  test('servizio presente ma che non apre senza uno script: ripiega sul pulsante', async () => {
    const p = pagina({ senzaScript: false, pulsante: true });
    assert.equal(await ensurePineEditorOpen(p.deps), true);
    assert.deepEqual(p.log, ['pulsante']);
  });

  test('servizio e pulsante assenti: voce «Editor Pine» del menu Prodotti, non «Pine Logs»', async () => {
    const p = pagina({ servizio: false, menu: true });
    assert.equal(await ensurePineEditorOpen(p.deps), true);
    assert.deepEqual(p.log, ['prodotti', 'voce']);
  });

  test('menu Prodotti: non preme una voce omonima gia\' presente fuori dal menu', async () => {
    const p = pagina({ servizio: false, menu: true, estranei: true });
    assert.equal(await ensurePineEditorOpen(p.deps), true);
    assert.deepEqual(p.log, ['prodotti', 'voce']);
  });

  test('tutti assenti: false entro 10 s circa', async () => {
    const p = pagina({ servizio: false });
    assert.equal(await ensurePineEditorOpen(p.deps), false);
    assert.ok(p.tempo() >= 10000 && p.tempo() <= 10500, String(p.tempo()));
  });
});

describe('openScript — per id, con l\'identita\' verificata', () => {
  test('tutti assenti: l\'errore dice di mettere la stella a «Editor Pine» nel menu Prodotti', async () => {
    const p = pagina({ servizio: false });
    await assert.rejects(openScript({ name: 'ORB' }, p.deps), /menu Prodotti.*stella.*«Editor Pine»/);
  });

  for (const name of ['VWAP New York 15m', 'VWAP New York 15m Strategy']) {
    test(`"${name}" (nome o titolo): aperto per id, con l'ultima versione salvata`, async () => {
      const p = pagina({ aperto: true, identita: ORB });
      const r = await openScript({ name }, p.deps);
      assert.deepEqual(p.aperture, [{
        scriptInfo: { script: { scriptIdPart: 'USER;vwap', version: '3.0' } }, openSourceId: 'study_menu',
      }]);
      assert.deepEqual(r, {
        success: true, opened: true, name: 'VWAP New York 15m', script_id: 'USER;vwap', version: '3.0',
        lines: 2, previous: { name: 'ORB', script_id: 'USER;orb' }, source: 'pine_service',
      });
    });
  }

  test('librerie: stessa strada', async () => {
    const p = pagina({ aperto: true, identita: ORB });
    assert.equal((await openScript({ name: 'LibUtili' }, p.deps)).script_id, 'USER;lib');
  });

  test('editor chiuso: prima lo apre e controlla le modifiche, poi apre lo script', async () => {
    const p = pagina({ identita: ORB });
    assert.equal((await openScript({ name: 'VWAP New York 15m' }, p.deps)).script_id, 'USER;vwap');
    assert.deepEqual(p.log, ['servizio', 'servizio:USER;vwap@3.0']);
  });

  test('editor chiuso con una bozza non salvata: rifiuto anche qui', async () => {
    const p = pagina({ identita: ORB, classe: 'x unsaved-abc' });
    await assert.rejects(openScript({ name: 'VWAP New York 15m' }, p.deps), /modifiche non salvate su "ORB"/);
    assert.deepEqual(p.log, ['servizio']);
  });

  test('editor chiuso che non si apre da solo: rifiuto, senza chiamare open() con lo script', async () => {
    const p = pagina({ senzaScript: false });
    await assert.rejects(openScript({ name: 'ORB' }, p.deps), /menu Prodotti.*stella.*«Editor Pine»/);
    assert.deepEqual(p.log, []);
  });

  test('stato che cambia un attimo prima di open(): il ricontrollo in pagina accetta solo "pulito"', async () => {
    for (const [classe, errore] of [['x unsaved-abc', /modifiche non salvate su "ORB"/], ['x altra', /Non so se/]]) {
      const p = pagina({ aperto: true, identita: ORB });
      const evaluate = (e) => { if (e.includes('USER;vwap')) p.s.classe = classe; return p.deps.evaluate(e); };
      await assert.rejects(openScript({ name: 'VWAP New York 15m' }, { ...p.deps, evaluate }), errore);
      assert.deepEqual(p.log, []);
    }
  });

  test('per id: sceglie quello anche se il nome e\' ambiguo; un id inesistente e\' un errore', async () => {
    const scripts = [...SCRIPT, { scriptIdPart: 'USER;copia', scriptName: 'ORB', scriptTitle: 'ORB', version: '1.0' }];
    const p = pagina({ aperto: true, scripts });
    assert.equal((await openScript({ name: 'USER;copia' }, p.deps)).script_id, 'USER;copia');
    await assert.rejects(openScript({ name: 'USER;cop' }, p.deps), /Nessuno script/);
  });

  test('gia\' aperto ma a una versione vecchia: lo dice', async () => {
    const p = pagina({ aperto: true, identita: { ...VWAP, version: '2.0' } });
    const r = await openScript({ name: 'VWAP New York 15m' }, p.deps);
    assert.equal(r.version, '2.0');
    assert.equal(r.latest_version, '3.0');
    assert.match(r.nota, /versione 2\.0.*3\.0/);
    const agg = await openScript({ name: 'VWAP New York 15m' }, pagina({ aperto: true, identita: VWAP }).deps);
    assert.equal('nota' in agg, false);
  });

  test('script gia\' aperto: successo senza riaprirlo', async () => {
    const p = pagina({ aperto: true, identita: VWAP });
    const r = await openScript({ name: 'VWAP New York 15m Strategy' }, p.deps);
    assert.equal(r.script_id, 'USER;vwap');
    assert.equal(r.already_open, true);
    assert.deepEqual(p.log, []);
  });

  test('si confronta l\'id, non il nome: omonimo con un altro id viene riaperto', async () => {
    const p = pagina({ aperto: true, identita: { ...VWAP, scriptIdPart: 'USER;altro' } });
    const r = await openScript({ name: 'VWAP New York 15m' }, p.deps);
    assert.equal(r.script_id, 'USER;vwap');
    assert.deepEqual(p.log, ['servizio:USER;vwap@3.0']);
  });

  test('modifiche non salvate: rifiuto prima di chiamare open(), anche sullo stesso script', async () => {
    for (const identita of [ORB, VWAP, null]) {
      const p = pagina({ aperto: true, identita, classe: 'x unsaved-abc' });
      await assert.rejects(openScript({ name: 'VWAP New York 15m' }, p.deps), /modifiche non salvate/);
      assert.deepEqual(p.log, []);
    }
  });

  test('stato delle modifiche ignoto: rifiuto, ma lo script gia\' aperto resta un successo', async () => {
    for (const classe of [null, 'x altra']) {
      const p = pagina({ aperto: true, identita: ORB, classe });
      await assert.rejects(openScript({ name: 'VWAP New York 15m' }, p.deps), /Non so se.*oppure apri un tuo script/);
      assert.deepEqual(p.log, []);
      const gia = pagina({ aperto: true, identita: VWAP, classe });
      assert.equal((await openScript({ name: 'VWAP New York 15m' }, gia.deps)).already_open, true);
    }
  });

  test('piu\' script corrispondenti: errore con nomi e id, anche se uno e\' gia\' aperto', async () => {
    const scripts = [...SCRIPT, { scriptIdPart: 'USER;copia', scriptName: 'Copia', scriptTitle: 'ORB', version: '1.0' }];
    const p = pagina({ aperto: true, identita: ORB, scripts });
    await assert.rejects(openScript({ name: 'ORB' }, p.deps), (e) => {
      for (const x of ['"ORB"', 'USER;orb', '"Copia"', 'USER;copia', 'passa l\'id']) assert.ok(e.message.includes(x), `${x}: ${e.message}`);
      return true;
    });
    assert.deepEqual(p.log, []);
  });

  test('nome assente: errore con l\'elenco completo, e nessuna corrispondenza parziale o di maiuscole', async () => {
    const tanti = Array.from({ length: 156 }, (_, i) => ({ scriptIdPart: `USER;${i}`, scriptName: `Script n${i}.`, scriptTitle: `T${i}`, version: '1.0' }));
    for (const name of ['Script n1', 'script n1.']) {
      const p = pagina({ aperto: true, scripts: tanti });
      await assert.rejects(openScript({ name }, p.deps), (e) => {
        for (const x of tanti) assert.ok(e.message.includes(x.scriptName) && e.message.includes(x.scriptTitle), x.scriptName);
        assert.ok(!e.message.includes('USER;'), 'solo nomi, niente id');
        return true;
      });
      assert.deepEqual(p.log, []);
    }
  });

  test('elenco illeggibile: errore, nessuna apertura', async () => {
    const p = pagina({ aperto: true, erroreElenco: true });
    await assert.rejects(openScript({ name: 'ORB' }, p.deps), /elenco/);
    assert.deepEqual(p.log, []);
  });

  test('l\'editor resta su un altro script o ne apre uno sbagliato: errore, mai successo', async () => {
    for (const apre of [() => null, () => 'USER;lib']) {
      const p = pagina({ aperto: true, identita: ORB, apre });
      await assert.rejects(openScript({ name: 'VWAP New York 15m' }, p.deps), /USER;vwap/);
    }
  });

  test('servizio assente: finestra «Apri script», cercando il nome salvato anche se e\' stato dato il titolo', async () => {
    const p = pagina({ aperto: true, identita: LIB, servizio: false });
    const r = await openScript({ name: 'ORB Titolo' }, p.deps);
    assert.equal(r.script_id, 'USER;orb');
    assert.equal(r.source, 'editor_ui');
    assert.deepEqual(p.log, ['finestra:USER;orb']);
  });
});

describe('editor appena aperto: si attende che lo script sia caricato', () => {
  const lento = (extra = {}) => pagina({ tardi: { identita: ORB, identitaA: 800, ...extra } });

  test('getIdentity: identita\' in ritardo e modifiche che compaiono dopo', async () => {
    const r = await getIdentity(lento({ sporcoA: 1000 }).deps);
    assert.equal(r.identity.script_id, 'USER;orb');
    assert.equal(r.is_new_unsaved, false);
    assert.equal(r.has_unsaved_changes, true);
  });

  test('getSource e setSource vedono l\'identita\' vera, non "script nuovo"', async () => {
    assert.equal((await getSource(lento().deps)).identity.script_id, 'USER;orb');
    const p = lento();
    assert.equal((await setSource({ source: 'x', expect_script_id: 'USER;orb' }, p.deps)).identity.script_id, 'USER;orb');
    const q = lento();
    await assert.rejects(setSource({ source: 'x', expect_script_id: 'USER;vwap' }, q.deps), /Identity mismatch/);
    assert.ok(!q.log.includes('scrittura'));
  });

  test('openScript: una bozza che risulta modificata solo dopo il caricamento ferma l\'apertura', async () => {
    const p = lento({ sporcoA: 1000 });
    await assert.rejects(openScript({ name: 'VWAP New York 15m' }, p.deps), /modifiche non salvate su "ORB"/);
    assert.deepEqual(p.log, ['servizio']);
  });

  test('script nuovo mai salvato: dopo circa 2 s si prosegue, identita\' null', async () => {
    const p = pagina();
    const r = await getIdentity(p.deps);
    assert.equal(r.identity, null);
    assert.equal(r.has_unsaved_changes, false);
    assert.ok(p.tempo() >= 2000 && p.tempo() < 4000, String(p.tempo()));
  });

  test('editor gia\' aperto: nessuna attesa', async () => {
    const p = pagina({ aperto: true, identita: ORB });
    await getIdentity(p.deps);
    assert.equal(p.tempo(), 0);
  });
});

describe('newScript — la prova di "script nuovo" non puo\' essere un\'identita\' non ancora caricata', () => {
  test('crea a partire da uno script aperto e da uno mai salvato', async () => {
    for (const identita of [ORB, null]) {
      const p = pagina({ aperto: true, identita });
      const r = await newScript({ type: 'strategy' }, p.deps);
      assert.equal(r.identity, null);
      assert.match(r.template, /strategy\(/);
      assert.deepEqual(p.log, ['crea:strategy']);
    }
  });

  test('editor appena aperto con modifiche tardive o stato ignoto: rifiuto, il menu non si tocca', async () => {
    for (const p of [
      pagina({ tardi: { identita: ORB, identitaA: 800, sporcoA: 1000 } }),
      pagina({ identita: ORB, classe: 'x altra' }),
    ]) {
      await assert.rejects(newScript({ type: 'strategy' }, p.deps), /unsaved changes|modifiche non salvate/);
      assert.deepEqual(p.log, ['servizio']);
    }
  });

  test('l\'identita\' arriva oltre l\'attesa e la creazione non ha effetto: errore, mai "creato"', async () => {
    for (const identitaA of [2700, 4000]) {
      const p = pagina({ tardi: { identita: ORB, identitaA }, crea: false });
      await assert.rejects(newScript({ type: 'strategy' }, p.deps), /Create-new did not take/);
    }
  });

  test('la creazione non ha effetto su uno script mai salvato: errore', async () => {
    const p = pagina({ aperto: true, crea: false });
    await assert.rejects(newScript({ type: 'strategy' }, p.deps), /Create-new did not take/);
  });
});

describe('readScriptSource — mai il primo di piu\' script', () => {
  const scripts = [
    { scriptIdPart: 'USER;a', scriptName: 'Alfa', scriptTitle: 'Uno', version: '1.0' },
    { scriptIdPart: 'USER;b', scriptName: 'ALFA', scriptTitle: 'Due', version: '2.0' },
    { scriptIdPart: 'USER;c', scriptName: 'Beta', scriptTitle: 'Uno', version: '3.0' },
  ];

  test('prima la corrispondenza esatta, poi senza maiuscole; id accettato', async () => {
    for (const [name, id] of [['ALFA', 'USER;b'], ['Alfa', 'USER;a'], ['beta', 'USER;c'], ['due', 'USER;b'], ['USER;c', 'USER;c']]) {
      const p = pagina({ scripts });
      const r = await readScriptSource({ name }, p.deps);
      assert.equal(r.script_id, id, name);
      assert.equal(r.source, 'a\nb');
      assert.equal(r.lines, 2);
      assert.equal(p.log.length, 1);
      assert.equal(p.s.aperto, false);
    }
  });

  test('piu\' corrispondenze: errore con gli id; nessuna: errore', async () => {
    for (const name of ['alfa', 'Uno']) {
      await assert.rejects(readScriptSource({ name }, pagina({ scripts }).deps), /USER;a.*passa l'id/);
    }
    await assert.rejects(readScriptSource({ name: 'Alf' }, pagina({ scripts }).deps), /Nessuno script/);
  });
});

describe('FIND_MODIFICHE — uno script nuovo mai toccato non ha nulla da perdere', () => {
  const nuovo = (codice, extra = {}) => pagina({ aperto: true, classe: 'x unsaved-abc', codice, ...extra });
  const modificato = (codice, extra) => nuovo(codice, extra).deps.evaluate(FIND_MODIFICHE);

  for (const [tipo, modello] of Object.entries(MODELLI)) {
    test(`${tipo}: modello intatto = non modificato, FIND_DIRTY resta grezzo`, async () => {
      assert.equal(await modificato(modello), false);
      assert.equal(await nuovo(modello).deps.evaluate(FIND_DIRTY), true);
    });

    test(`${tipo}: tollera solo autore, versione, titolo, fine riga e spazi in coda`, async () => {
      for (const v of [
        modello.replace('© PineAlgos', '© Un Altro'),
        modello.replace('@version=6', '@version=7'),
        modello.replace(/\("[^"]*"/, '("My script"'),
        modello.replace(/\n/g, '\r\n'),
        modello.replace(/\n/g, '  \n'),
        modello.trimEnd(),
        `${modello}\n\n`,
      ]) assert.equal(await modificato(v), false, JSON.stringify(v));
    });

    test(`${tipo}: un carattere in piu' o in meno, ovunque dopo l'intestazione, = modificato`, async () => {
      const righe = modello.split('\n');
      for (let i = 2; i < righe.length; i++) {
        const con = (r) => [...righe.slice(0, i), r, ...righe.slice(i + 1)].join('\n');
        assert.equal(await modificato(con(`${righe[i]}x`)), true, `riga ${i + 1}, in coda`);
        assert.equal(await modificato(con(`x${righe[i]}`)), true, `riga ${i + 1}, in testa`);
        // La riga vuota in fondo e' spazio in coda: li' uno spazio davanti e' tollerato.
        if (righe[i]) assert.equal(await modificato(con(` ${righe[i]}`)), true, `riga ${i + 1}, spazio`);
        if (righe[i]) assert.equal(await modificato(con(righe[i].slice(0, -1))), true, `riga ${i + 1}, tolto`);
      }
      assert.equal(await modificato(`\n${modello}`), true);
      assert.equal(await modificato(`${modello}// nota\n`), true);
      assert.equal(await modificato(modello.split('\n').slice(2).join('\n')), true, 'senza intestazione');
    });

    test(`${tipo}: con un'identita' vale il segnale grezzo`, async () => {
      assert.equal(await modificato(modello, { identita: ORB }), true);
      assert.equal(await modificato(modello, { identita: ORB, classe: 'x saved-abc' }), false);
    });
  }

  test('numeri cambiati, tab diventati spazi, commento in intestazione: modificato', async () => {
    for (const v of [
      MODELLI.strategy.replace('14', '15'),
      MODELLI.strategy.replace('overlay=true', 'overlay=false'),
      MODELLI.library.replace('\tx', '    x'),
      MODELLI.indicator.replace('// © PineAlgos', 'x = 1'),
      MODELLI.indicator.replace(/^.*\n/, '// il mio appunto\n'),
    ]) assert.equal(await modificato(v), true, JSON.stringify(v));
  });

  test('editor vuoto senza identita\' = non modificato; con identita\' = modificato', async () => {
    for (const v of ['', ' \n']) {
      assert.equal(await modificato(v), false);
      assert.equal(await modificato(v, { identita: ORB }), true);
    }
  });

  test('stato ignoto resta ignoto, anche sul modello intatto', async () => {
    assert.equal(await modificato(MODELLI.indicator, { classe: 'x altra' }), null);
  });
});

describe('script nuovo mai toccato: nessun vicolo cieco', () => {
  for (const type of ['strategy', 'library', 'indicator']) {
    test(`newScript ${type}, poi un altro newScript, poi openScript`, async () => {
      const p = pagina({ aperto: true, identita: ORB });
      await newScript({ type }, p.deps);
      assert.equal((await getIdentity(p.deps)).has_unsaved_changes, false);
      await newScript({ type }, p.deps);
      assert.equal((await openScript({ name: 'VWAP New York 15m' }, p.deps)).script_id, 'USER;vwap');
    });
  }

  test('script nuovo con del codice: rifiuto che dice cos\'e\' e cosa fare', async () => {
    const p = pagina({ aperto: true, classe: 'x unsaved-abc', codice: `${MODELLI.strategy}x` });
    for (const prova of [openScript({ name: 'ORB' }, p.deps), newScript({ type: 'strategy' }, p.deps)]) {
      await assert.rejects(prova, /script nuovo, mai salvato.*In TradingView.*salva.*scarta.*riprova/i);
    }
    assert.deepEqual(p.log, []);
  });

  test('script salvato con modifiche: il rifiuto dice quale e cosa fare', async () => {
    const p = pagina({ aperto: true, identita: ORB, classe: 'x unsaved-abc' });
    for (const prova of [openScript({ name: 'VWAP New York 15m' }, p.deps), newScript({ type: 'strategy' }, p.deps)]) {
      await assert.rejects(prova, /modifiche non salvate su "ORB" \(USER;orb\).*In TradingView.*salva.*scarta.*riprova/i);
    }
  });

  test('save del modello intatto: riesce solo se TradingView conferma il salvataggio', async () => {
    const con = (salva) => pagina({ aperto: true, classe: 'x unsaved-abc', codice: MODELLI.strategy, salva });
    const r = await save({ name: 'Nuovo' }, con('ok').deps);
    assert.equal(r.script_id, 'USER;nuovo');
    assert.equal(r.created, true);
    await assert.rejects(save({ name: 'Nuovo' }, con('niente').deps), /Save did not complete/);
    await assert.rejects(save({ name: 'Nuovo' }, con('soloIdentita').deps), /still reports unsaved changes/);
  });

  test('btPronto: chiude l\'editor sul modello intatto, non se c\'e\' anche solo un carattere', async () => {
    const prepara = (p) => preparaTradingView({ ...p.deps, client: {}, ensureTesterPanel: async () => ({ ok: true }) });
    const p = pagina({ aperto: true, classe: 'x unsaved-abc', codice: MODELLI.library });
    assert.equal((await prepara(p)).nota, undefined);
    assert.deepEqual(p.log, ['chiuso:pine']);
    const q = pagina({ aperto: true, classe: 'x unsaved-abc', codice: `${MODELLI.library}x` });
    assert.match((await prepara(q)).nota, /modifiche non salvate/);
    assert.deepEqual(q.log, []);
  });
});

describe('finestra "Salvare lo script prima di cambiare?"', () => {
  // Il caso visto dal vivo: script nuovo, un carattere scritto e tolto. Testo intatto, TradingView chiede.
  const intatto = (chiede = {}, extra = {}) => pagina({
    aperto: true, classe: 'x unsaved-abc', codice: MODELLI.strategy, chiede, ...extra,
  });
  const APRI = { name: 'VWAP New York 15m' };

  test('openScript, contenuto intatto: «Non salvare» e lo script si apre', async () => {
    const p = intatto();
    assert.equal((await openScript(APRI, p.deps)).script_id, 'USER;vwap');
    assert.deepEqual(p.log, ['servizio:USER;vwap@3.0', 'nonSalvare']);
    assert.equal(p.aperte(), 0);
  });

  test('openScript senza servizio (finestra «Apri script»): stessa risposta', async () => {
    const p = intatto({}, { servizio: false });
    assert.equal((await openScript(APRI, p.deps)).source, 'editor_ui');
    assert.deepEqual(p.log, ['finestra:USER;vwap', 'nonSalvare']);
  });

  test('newScript, da script nuovo o salvato: «Non salvare» e si crea', async () => {
    for (const p of [intatto(), pagina({ aperto: true, identita: ORB, chiede: {} })]) {
      const r = await newScript({ type: 'library' }, p.deps);
      assert.equal(r.template, MODELLI.library);
      assert.deepEqual(p.log, ['crea:library', 'nonSalvare']);
      assert.equal(p.aperte(), 0);
    }
  });

  test('finestra che si chiude con ritardo: si risponde una volta sola', async () => {
    const p = intatto({ resta: 700 });
    // Mentre la finestra sparisce lo script nuovo si sta caricando e lo stato e' ignoto.
    const evaluate = (e) => { if (p.log.includes('nonSalvare')) p.s.classe = 'x altra'; return p.deps.evaluate(e); };
    assert.equal((await openScript(APRI, { ...p.deps, evaluate })).script_id, 'USER;vwap');
    assert.deepEqual(p.log, ['servizio:USER;vwap@3.0', 'nonSalvare']);
    assert.equal(p.aperte(), 0);
  });

  for (const [nome, appare, errore] of [
    ['modificato', ({ testo }) => { testo.v += 'x'; }, /script nuovo, mai salvato/],
    ['ignoto', ({ s }) => { s.classe = 'x altra'; }, /Non so se/],
  ]) {
    test(`contenuto diventato ${nome}: «Annulla», rifiuto, bozza intatta`, async () => {
      for (const [prova, servizio] of [[(d) => openScript(APRI, d), true], [(d) => openScript(APRI, d), false], [(d) => newScript({ type: 'library' }, d), true]]) {
        const p = intatto({ appare }, { servizio });
        await assert.rejects(prova(p.deps), errore);
        assert.deepEqual(p.log.slice(1), ['annulla']);
        assert.ok(p.testo.v.startsWith(MODELLI.strategy));
        assert.equal(p.s.identita, null);
        assert.equal(p.aperte(), 0);
      }
    });
  }

  test('«Non salvare» senza effetto: errore a fine attesa e nessuna finestra lasciata', async () => {
    for (const prova of [(d) => openScript(APRI, d), (d) => newScript({ type: 'strategy' }, d)]) {
      const p = intatto({ sorda: true });
      await assert.rejects(prova(p.deps));
      assert.deepEqual(p.log.slice(1), ['nonSalvare', 'annulla']);
      assert.equal(p.aperte(), 0);
      assert.equal(p.testo.v, MODELLI.strategy);
    }
  });

  test('piu\' finestre insieme: nessun clic, e l\'errore lo dice', async () => {
    const p = intatto({ quante: 2 });
    await assert.rejects(openScript(APRI, p.deps), /2 finestre/);
    assert.deepEqual(p.log, ['servizio:USER;vwap@3.0']);
  });

  test('finestra rimasta da prima: «Annulla», mai «Non salvare», poi i controlli normali', async () => {
    const p = intatto(null);
    p.mostraFinestra();
    assert.equal((await openScript(APRI, p.deps)).script_id, 'USER;vwap');
    assert.deepEqual(p.log, ['annulla', 'servizio:USER;vwap@3.0']);

    const q = pagina({ aperto: true, identita: ORB, classe: 'x unsaved-abc' });
    q.mostraFinestra();
    await assert.rejects(newScript({ type: 'strategy' }, q.deps), /modifiche non salvate su "ORB"/);
    assert.deepEqual(q.log, ['annulla']);

    const g = pagina({ aperto: true, identita: ORB });
    g.mostraFinestra();
    assert.equal((await getIdentity(g.deps)).identity.script_id, 'USER;orb');
    assert.deepEqual(g.log, ['annulla']);
  });

  test('altro avviso senza «Non salvare»: mai toccato', async () => {
    const p = pagina({ aperto: true, identita: ORB });
    p.mostraFinestra(undefined, ['save', 'cancel']);
    p.mostraFinestra(undefined, ['dontSave']);
    await openScript(APRI, p.deps);
    assert.deepEqual(p.log, ['servizio:USER;vwap@3.0']);
    assert.equal(p.aperte(), 2);
    const q = pagina({ aperto: true, identita: ORB, apre: () => null });
    q.mostraFinestra(undefined, ['save', 'cancel']);
    await assert.rejects(openScript(APRI, q.deps), /Apertura non riuscita/);
    assert.equal(q.aperte(), 1);
  });

  test('btPronto: chiude con «Annulla» la finestra rimasta, poi procede', async () => {
    const prepara = (p) => preparaTradingView({ ...p.deps, client: {}, ensureTesterPanel: async () => { p.log.push('pannello'); return { ok: true }; } });
    const p = intatto(null);
    p.mostraFinestra();
    assert.deepEqual(await prepara(p), { ok: true });
    assert.deepEqual(p.log, ['annulla', 'chiuso:pine', 'pannello']);

    const chiuso = pagina();
    chiuso.mostraFinestra();
    await prepara(chiuso);
    assert.deepEqual(chiuso.log, ['annulla', 'pannello'], 'anche a editor chiuso');

    const due = pagina();
    due.mostraFinestra(); due.mostraFinestra();
    assert.match((await prepara(due)).nota, /2 finestre/);
    assert.deepEqual(due.log, ['pannello']);

    const altro = pagina();
    altro.mostraFinestra(undefined, ['cancel']);
    await prepara(altro);
    assert.deepEqual(altro.log, ['pannello']);
  });
});
