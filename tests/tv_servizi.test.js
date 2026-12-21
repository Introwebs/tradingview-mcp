/**
 * tvServizi.js: il codice iniettato che trova un servizio interno di TradingView da webpack, provato
 * contro un webpack finto. Gli id dei moduli cambiano a ogni rilascio: si cerca per contenuto.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import vm from 'node:vm';
import { trovaServizio, codiceServizio } from '../src/core/tvServizi.js';

/** Webpack finto: `moduli` = { id: { src, exports } }; `chiamate` conta le letture di q.m. */
function pagina(moduli) {
  const m = {};
  for (const [id, mod] of Object.entries(moduli)) {
    // String(fn) include i commenti: il sorgente "cercabile" sta li'.
    m[id] = new Function(`/* ${mod.src} */`);
  }
  const q = (id) => moduli[id].exports;
  q.m = m;
  const window = { webpackChunktradingview: { push(arr) { arr[2](q); } } };
  const ctx = vm.createContext({ window });
  return { evaluate: async (expr) => vm.runInContext(expr, ctx), window };
}

function modulo(id, nome, chiusure) {
  return {
    [`d${id}`]: { src: `{X:()=>r}createServiceDescriptor)("${nome}")`, exports: { X: { nome } } },
    [`s${id}`]: {
      src: '{serviceOrNull:()=>f}',
      exports: { serviceOrNull: (d) => (d.nome === nome ? chiusure : null) },
    },
  };
}

test('trova il servizio per descrittore e ci esegue il corpo nella pagina', async () => {
  const chiamate = [];
  const p = pagina({
    ...modulo(1, 'PageLayoutService', { closeSidePanel: (n) => chiamate.push(n) }),
    altro: { src: 'niente', exports: {} },
  });
  const r = await trovaServizio(p.evaluate, 'PageLayoutService', `svc.closeSidePanel('pine'); return 7;`);
  assert.deepEqual(r, { trovato: true, valore: 7 });
  assert.deepEqual(chiamate, ['pine']);
});

test('descrittori diversi: trova quello chiesto, per nome ("pine.editor-api")', async () => {
  const p = pagina({
    ...modulo(1, 'PageLayoutService', { chi: 'layout' }),
    ...modulo(2, 'pine.editor-api', { chi: 'editor' }),
  });
  assert.equal((await trovaServizio(p.evaluate, 'pine.editor-api', 'return svc.chi;')).valore, 'editor');
  assert.equal((await trovaServizio(p.evaluate, 'PageLayoutService', 'return svc.chi;')).valore, 'layout');
});

test('servizio assente, webpack assente o errore nella pagina: trovato = false, mai un lancio', async () => {
  const p = pagina({ ...modulo(1, 'PageLayoutService', {}) });
  assert.deepEqual(await trovaServizio(p.evaluate, 'Inesistente', 'return 1;'), { trovato: false });
  const ctx = vm.createContext({ window: {} });
  assert.deepEqual(await trovaServizio(async (e) => vm.runInContext(e, ctx), 'PageLayoutService', 'return 1;'), { trovato: false });
  assert.deepEqual(await trovaServizio(async () => { throw new Error('cdp'); }, 'PageLayoutService', 'return 1;'), { trovato: false });
});

test('il risultato si tiene in pagina; se i moduli cambiano si cerca di nuovo', async () => {
  const moduli = modulo(1, 'PageLayoutService', { v: 1 });
  const p = pagina(moduli);
  assert.equal((await trovaServizio(p.evaluate, 'PageLayoutService', 'return svc.v;')).valore, 1);
  assert.ok(p.window.__paTvServizi.PageLayoutService, 'lookup tenuto');
  // Nuovo rilascio: stessi servizi, id diversi. Il valore tenuto non regge e si riscansiona.
  delete moduli.d1; delete moduli.s1;
  Object.assign(moduli, modulo(9, 'PageLayoutService', { v: 2 }));
  const m = {};
  for (const [id, mod] of Object.entries(moduli)) m[id] = new Function(`/* ${mod.src} */`);
  const q = (id) => moduli[id].exports; q.m = m;
  p.window.webpackChunktradingview.push = (arr) => arr[2](q);
  assert.equal((await trovaServizio(p.evaluate, 'PageLayoutService', 'return svc.v;')).valore, 2);
});

test('codiceServizio e\' codice sincrono (si valuta in una evaluate)', () => {
  assert.match(codiceServizio('PageLayoutService', 'return 1;'), /createServiceDescriptor/);
});
