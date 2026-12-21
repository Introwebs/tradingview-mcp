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
import { FIND_MONACO, FIND_IDENTITY, ensurePineEditorOpen, openScript } from '../src/core/pine.js';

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
 */
function pagina({
  aperto = false, identita = null, classe = 'x saved-abc', servizio = true, senzaScript = true,
  pulsante = false, menu = false, finestra = true, scripts = SCRIPT, erroreElenco = false,
  apre = (rif) => rif.scriptIdPart,
} = {}) {
  const s = { aperto, identita, classe, righe: false, vociMenu: false, menuProdotti: false };
  const log = [];
  const aperture = [];
  let t = 0;

  const identitaDi = (id) => {
    const x = scripts.find((y) => y.scriptIdPart === id);
    return x ? { ...x, pineVersion: 6 } : null;
  };
  const apri = (evento) => { log.push(evento); s.aperto = true; };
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
      if (id) { s.aperto = true; s.identita = identitaDi(id); s.classe = 'x saved-abc'; }
    },
  };
  const moduli = servizio ? {
    d: { src: 'createServiceDescriptor)("pine.editor-api")', exports: { X: {} } },
    s: { src: '{serviceOrNull:()=>f}', exports: { serviceOrNull: () => svc } },
  } : {};
  const q = (id) => moduli[id].exports;
  q.m = Object.fromEntries(Object.entries(moduli).map(([id, m]) => [id, new Function(`/* ${m.src} */`)]));

  const editor = { getDomNode: () => visibile, getValue: () => 'riga 1\nriga 2' };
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
    ...visibile, textContent: testo, click, getAttribute: (k) => attr[k] ?? null,
  });
  const bottoneProdotti = nodo('Prodotti', () => { log.push('prodotti'); s.menuProdotti = !s.menuProdotti; });

  const document = {
    querySelector(sel) {
      if (sel.includes('pine-script-save-button')) return s.aperto && s.classe !== null ? { className: s.classe } : null;
      if (sel.includes('pine-dialog-button')) return pulsante ? nodo('', () => apri('pulsante')) : null;
      if (sel.includes('pine-script-title-button')) return s.aperto ? nodo('', () => { s.vociMenu = true; }) : null;
      return null;
    },
    querySelectorAll(sel) {
      if (sel === '.monaco-editor.pine-editor-monaco') return s.aperto ? [contenitore()] : [];
      if (sel.includes('itemRow-')) {
        if (!s.righe) return [];
        return scripts.map((x) => ({
          querySelector: (k) => (k.includes('titleText-')
            ? { textContent: x.scriptName }
            : { click: () => { log.push(`finestra:${x.scriptIdPart}`); s.identita = identitaDi(x.scriptIdPart); } }),
        }));
      }
      if (sel === '[role="menuitem"]') {
        return s.vociMenu ? [nodo('Crea', () => {}, { 'aria-haspopup': 'menu' }), nodo('Apri', () => { s.righe = finestra; })] : [];
      }
      if (sel.includes('button') || sel.includes('menuitem')) {
        const n = [];
        if (menu) n.push(bottoneProdotti);
        if (s.menuProdotti) n.push(nodo('Pine Logs', () => log.push('logs')), nodo('Editor Pine', () => apri('voce')));
        return n;
      }
      return [];
    },
  };

  const ctx = vm.createContext({
    window: { webpackChunktradingview: { push: (a) => a[2](q) } },
    document,
    fetch: async () => ({ json: async () => (erroreElenco ? { detail: 'no' } : scripts) }),
  });
  const evaluate = async (e) => {
    const v = await vm.runInContext(e, ctx);
    return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
  };
  return {
    s, log, aperture,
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

  test('editor chiuso che si apre solo insieme a uno script: lo apre per id', async () => {
    const p = pagina({ senzaScript: false });
    assert.equal((await openScript({ name: 'ORB' }, p.deps)).script_id, 'USER;orb');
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
      await assert.rejects(openScript({ name: 'VWAP New York 15m' }, p.deps), /Non so se/);
      assert.deepEqual(p.log, []);
      const gia = pagina({ aperto: true, identita: VWAP, classe });
      assert.equal((await openScript({ name: 'VWAP New York 15m' }, gia.deps)).already_open, true);
    }
  });

  test('piu\' script corrispondenti: errore con nomi e id, anche se uno e\' gia\' aperto', async () => {
    const scripts = [...SCRIPT, { scriptIdPart: 'USER;copia', scriptName: 'Copia', scriptTitle: 'ORB', version: '1.0' }];
    const p = pagina({ aperto: true, identita: ORB, scripts });
    await assert.rejects(openScript({ name: 'ORB' }, p.deps), (e) => {
      for (const x of ['"ORB"', 'USER;orb', '"Copia"', 'USER;copia']) assert.ok(e.message.includes(x), `${x}: ${e.message}`);
      return true;
    });
    assert.deepEqual(p.log, []);
  });

  test('nome assente: errore con l\'elenco completo, e nessuna corrispondenza parziale o di maiuscole', async () => {
    const tanti = Array.from({ length: 156 }, (_, i) => ({ scriptIdPart: `USER;${i}`, scriptName: `Script n${i}.`, scriptTitle: `T${i}`, version: '1.0' }));
    for (const name of ['Script n1', 'script n1.']) {
      const p = pagina({ aperto: true, scripts: tanti });
      await assert.rejects(openScript({ name }, p.deps), (e) => {
        for (const x of tanti) assert.ok(e.message.includes(x.scriptName), x.scriptName);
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
