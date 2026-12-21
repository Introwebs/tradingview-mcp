/**
 * preparaTradingView: finestra in primo piano, editor chiuso solo se pulito, pannello pronto.
 * E FIND_DIRTY con le classi vere del bottone di salvataggio (il vecchio indexOf diceva sempre "pulito").
 */
import { test } from 'node:test';
import assert from 'node:assert';
import vm from 'node:vm';
import { preparaTradingView } from '../src/core/btPronto.js';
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

/** Banco: `s` = stato della pagina. Registra le chiamate. */
function banco({ nascosta = false, editor = false, sporco = false, tornaVisibile = true, servizio = true, pannello = { ok: true } } = {}) {
  const log = [];
  const s = { nascosta, editor, sporco };
  return {
    log, s,
    client: { Page: { bringToFront: async () => { log.push('bringToFront'); if (tornaVisibile) s.nascosta = false; } } },
    evaluate: async (expr) => {
      if (expr.includes('document.hidden')) return { ...s };
      if (expr.includes("querySelector('.monaco-editor')") && !expr.includes('hidden')) return s.editor;
      if (expr.includes('closeSidePanel') || expr.includes('webpackChunk')) {
        if (!servizio) return { trovato: false };
        log.push('closeSidePanel(pine)'); s.editor = false; return { trovato: true, valore: true };
      }
      // attendiPulsantePeriodo
      return { trovato: true, label: 'x', larghezza: 900 };
    },
    ensureTesterPanel: async () => { log.push('pannello'); return pannello; },
    sleep: async () => {},
  };
}
const esegui = (b) => preparaTradingView({ client: b.client, evaluate: b.evaluate, ensureTesterPanel: b.ensureTesterPanel, sleep: b.sleep });

test('finestra visibile: nessun bringToFront', async () => {
  const b = banco();
  assert.deepEqual(await esegui(b), { ok: true });
  assert.deepEqual(b.log, ['pannello']);
});

test('finestra nascosta: bringToFront, rilegge, prosegue', async () => {
  const b = banco({ nascosta: true });
  assert.deepEqual(await esegui(b), { ok: true });
  assert.deepEqual(b.log, ['bringToFront', 'pannello']);
});

test('finestra ancora nascosta dopo bringToFront: window_hidden col rimedio, il pannello non si tocca', async () => {
  const b = banco({ nascosta: true, tornaVisibile: false });
  const r = await esegui(b);
  assert.equal(r.ok, false);
  assert.equal(r.error.kind, 'window_hidden');
  assert.match(r.error.detail, /primo piano/);
  assert.ok(!b.log.includes('pannello'));
});

test('pannello non pronto: panel_not_open col motivo del pannello', async () => {
  const b = banco({ pannello: { ok: false, error: 'pannello chiuso' } });
  const r = await esegui(b);
  assert.deepEqual(r, { ok: false, error: { kind: 'panel_not_open', detail: 'pannello chiuso' } });
});

test('editor aperto e pulito: chiuso con closeSidePanel prima del pannello', async () => {
  const b = banco({ editor: true, sporco: false });
  assert.deepEqual(await esegui(b), { ok: true });
  assert.deepEqual(b.log, ['closeSidePanel(pine)', 'pannello']);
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
  assert.equal(r.ok, true);
  assert.match(r.nota, /Non so se/);
  assert.deepEqual(b.log, ['pannello']);
});

test('servizio non trovato: si prosegue senza errore', async () => {
  const b = banco({ editor: true, sporco: false, servizio: false });
  assert.equal((await esegui(b)).ok, true);
  assert.deepEqual(b.log, ['pannello']);
});

test('senza evaluate resta solo il pannello (test con pannello finto)', async () => {
  const log = [];
  const r = await preparaTradingView({ ensureTesterPanel: async () => { log.push('p'); return { ok: true }; } });
  assert.deepEqual(r, { ok: true });
  assert.deepEqual(log, ['p']);
});
