/**
 * preparaTradingView: finestra in primo piano, editor chiuso solo se pulito, pannello pronto.
 * E FIND_DIRTY con le classi vere del bottone di salvataggio (il vecchio indexOf diceva sempre "pulito").
 */
import { test } from 'node:test';
import assert from 'node:assert';
import vm from 'node:vm';
import { preparaTradingView, EDITOR_VISIBILE } from '../src/core/btPronto.js';
import { FIND_DIRTY } from '../src/core/pine.js';

const SALVATO = 'button-x apply-common-tooltip saved-lN2I26jn button-y';
const MODIFICATO = 'button-x apply-common-tooltip unsaved-lN2I26jn button-y';

function dirty(className) {
  const document = { querySelector: () => (className === undefined ? null : { className }) };
  return vm.runInNewContext(FIND_DIRTY, { document });
}

test('FIND_DIRTY: unsaved- = modificato, saved- = pulito, altro o assente = ignoto', () => {
  assert.equal(dirty(MODIFICATO), true);
  assert.equal(dirty(SALVATO), false);
  assert.equal(dirty('button-x altra-classe'), null);
  assert.equal(dirty(undefined), null);
});

/** Banco: `s` = stato della pagina. `log` = eventi, `exprs` = espressioni valutate. */
function banco({
  nascosta = false, editor = false, sporco = false, servizio = true, pannello = { ok: true },
  tornaVisibile = true, visibileDopoLetture = null, pulsante = true, evaluateLancia = false,
} = {}) {
  const log = [];
  const exprs = [];
  let letture = 0;
  const s = { nascosta, editor, sporco };
  return {
    log, exprs, s,
    client: { Page: { bringToFront: async () => { log.push('bringToFront'); if (tornaVisibile) s.nascosta = false; } } },
    evaluate: async (expr) => {
      exprs.push(expr);
      if (evaluateLancia) throw new Error('cdp');
      if (expr.includes('document.hidden')) {
        letture += 1;
        if (s.nascosta && visibileDopoLetture != null && letture > visibileDopoLetture) s.nascosta = false;
        return { ...s };
      }
      if (expr === EDITOR_VISIBILE) return s.editor;
      if (expr.includes('closeSidePanel') || expr.includes('webpackChunk')) {
        if (!servizio) return { trovato: false };
        log.push('closeSidePanel'); s.editor = false; return { trovato: true, valore: true };
      }
      return { trovato: pulsante, label: 'x', larghezza: 900 }; // attendiPulsantePeriodo
    },
    ensureTesterPanel: async () => { log.push('pannello'); return pannello; },
    sleep: async () => {},
  };
}
const esegui = (b) => preparaTradingView({ client: b.client, evaluate: b.evaluate, ensureTesterPanel: b.ensureTesterPanel, sleep: b.sleep });

test('EDITOR_VISIBILE conta solo l\'editor Pine visibile, non le istanze fantasma 0x0', () => {
  const nodo = (visibile) => ({ offsetParent: visibile ? {} : null, offsetWidth: visibile ? 800 : 0, offsetHeight: visibile ? 600 : 0 });
  const conta = (nodi) => vm.runInNewContext(EDITOR_VISIBILE, { document: { querySelectorAll: () => nodi } });
  assert.equal(conta([nodo(false)]), false, 'solo un fantasma');
  assert.equal(conta([]), false);
  assert.equal(conta([nodo(false), nodo(true)]), true);
});

test('finestra visibile: nessun bringToFront', async () => {
  const b = banco();
  assert.deepEqual(await esegui(b), { ok: true });
  assert.deepEqual(b.log, ['pannello']);
});

test('finestra nascosta: bringToFront, poi si aspetta fino a ~2 s che torni visibile', async () => {
  const b = banco({ nascosta: true, tornaVisibile: false, visibileDopoLetture: 4 });
  assert.deepEqual(await esegui(b), { ok: true });
  assert.deepEqual(b.log, ['bringToFront', 'pannello']);
});

test('ancora nascosta ma il pannello si apre: si misura, con una nota in italiano', async () => {
  const b = banco({ nascosta: true, tornaVisibile: false });
  const r = await esegui(b);
  assert.equal(r.ok, true);
  assert.match(r.nota, /finestra di TradingView/);
  assert.ok(b.log.includes('pannello'));
});

test('ancora nascosta E pannello non pronto: window_hidden col rimedio', async () => {
  const b = banco({ nascosta: true, tornaVisibile: false, pannello: { ok: false, error: 'x' } });
  const r = await esegui(b);
  assert.equal(r.ok, false);
  assert.equal(r.error.kind, 'window_hidden');
  assert.match(r.error.detail, /primo piano/);
});

test('pannello non pronto con la pagina visibile: panel_not_open col motivo del pannello', async () => {
  const b = banco({ pannello: { ok: false, error: 'pannello chiuso' } });
  assert.deepEqual(await esegui(b), { ok: false, error: { kind: 'panel_not_open', detail: 'pannello chiuso' } });
});

test('editor aperto e pulito: chiuso con closeSidePanel(\'pine\') di PageLayoutService, prima del pannello', async () => {
  const b = banco({ editor: true, sporco: false });
  assert.deepEqual(await esegui(b), { ok: true });
  assert.deepEqual(b.log, ['closeSidePanel', 'pannello']);
  const chiusura = b.exprs.find((e) => e.includes('closeSidePanel'));
  assert.ok(chiusura.includes('PageLayoutService'));
  assert.ok(chiusura.includes("closeSidePanel('pine')"));
});

test('editor con modifiche non salvate: non si tocca, si prosegue con una nota', async () => {
  const b = banco({ editor: true, sporco: true });
  const r = await esegui(b);
  assert.equal(r.ok, true);
  assert.match(r.nota, /modifiche non salvate/);
  assert.deepEqual(b.log, ['pannello']);
});

test('editor in stato ignoto: non si chiude, nota', async () => {
  const b = banco({ editor: true, sporco: null });
  const r = await esegui(b);
  assert.match(r.nota, /Non so se/);
  assert.deepEqual(b.log, ['pannello']);
});

test('note insieme: finestra nascosta ed editor modificato', async () => {
  const b = banco({ nascosta: true, tornaVisibile: false, editor: true, sporco: true });
  const r = await esegui(b);
  assert.match(r.nota, /finestra di TradingView/);
  assert.match(r.nota, /modifiche non salvate/);
});

test('servizio non trovato: si prosegue senza errore', async () => {
  const b = banco({ editor: true, sporco: false, servizio: false });
  assert.equal((await esegui(b)).ok, true);
  assert.deepEqual(b.log, ['pannello']);
});

test('pulsante del periodo mai trovato: si prosegue lo stesso, ok', async () => {
  const b = banco({ pulsante: false });
  assert.deepEqual(await esegui(b), { ok: true });
});

test('evaluate che lancia ovunque: si prosegue col pannello, ok', async () => {
  const b = banco({ evaluateLancia: true });
  assert.deepEqual(await esegui(b), { ok: true });
  assert.deepEqual(b.log, ['pannello']);
});

test('senza evaluate resta solo il pannello (test con pannello finto)', async () => {
  const log = [];
  const r = await preparaTradingView({ ensureTesterPanel: async () => { log.push('p'); return { ok: true }; } });
  assert.deepEqual(r, { ok: true });
  assert.deepEqual(log, ['p']);
});

test('account in uso su un altro dispositivo: ci si ferma subito, senza toccare niente', async () => {
  const b = banco({ nascosta: true, editor: true });
  const { evaluate } = b;
  b.evaluate = async (e) => (e.includes('gopro') ? 'sessione' : evaluate(e));
  const r = await esegui(b);
  assert.equal(r.ok, false);
  assert.equal(r.error.kind, 'session_disconnected');
  assert.match(r.error.detail, /in uso su un altro dispositivo.*«Connetti»/);
  assert.deepEqual([b.log, b.exprs], [[], []]);
});
