/**
 * I test non devono mai raggiungere la TradingView vera: sotto `node --test` ogni ingresso al CDP si
 * rifiuta, salvo consenso esplicito (TV_TEST_LIVE=1, impostato solo da e2e.test.js).
 */
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Porta irraggiungibile: se la guardia mancasse, questi test non toccherebbero comunque TradingView.
process.env.TV_CDP_PORT = '1';
const connection = await import('../src/connection.js');
const tab = await import('../src/core/tab.js');
const { launch } = await import('../src/core/health.js');

const GUARDIA = /TV_TEST_LIVE/;
const originale = process.env.TV_TEST_LIVE;
beforeEach(() => { delete process.env.TV_TEST_LIVE; });
after(() => { if (originale !== undefined) process.env.TV_TEST_LIVE = originale; });

const ingressi = {
  getClient: () => connection.getClient(),
  connect: () => connection.connect(),
  reconnectTo: () => connection.reconnectTo('x'),
  getTargetInfo: () => connection.getTargetInfo(),
  evaluate: () => connection.evaluate('1'),
  evaluateAsync: () => connection.evaluateAsync('1'),
  'tab.list': () => tab.list(),
  'tab.newTab': () => tab.newTab(),
  'tab.closeTab': () => tab.closeTab(),
  'tab.switchTab': () => tab.switchTab({ index: 0 }),
};
for (const [nome, chiama] of Object.entries(ingressi)) {
  test(`${nome}: rifiutato nei test`, async () => {
    const t0 = Date.now();
    await assert.rejects(chiama(), GUARDIA);
    assert.ok(Date.now() - t0 < 400, 'subito, senza tentativi di connessione');
  });
}

test('launch senza dipendenze finte: rifiutato (chiuderebbe TradingView)', async (t) => {
  // Solo se la guardia c'e': senza, questa chiamata avvierebbe davvero TradingView.
  if (typeof connection.bloccaNeiTest !== 'function') return t.assert.fail('guardia assente');
  await assert.rejects(launch({ kill_existing: false, port: 1 }), GUARDIA);
});

test('col consenso esplicito la guardia lascia passare', async () => {
  process.env.TV_TEST_LIVE = '1';
  await assert.rejects(tab.list(), (e) => !GUARDIA.test(e.message));
});

test('i processi figli ereditano la guardia; fuori dai test non c\'e\'', () => {
  const url = new URL('../src/connection.js', import.meta.url).href;
  const codice = `import(${JSON.stringify(url)}).then((m) => { m.bloccaNeiTest(); console.log('libero'); }).catch((e) => console.log(e.message))`;
  const lancia = (env) => spawnSync(process.execPath, ['-e', codice], { env, encoding: 'utf8', cwd: fileURLToPath(new URL('..', import.meta.url)) }).stdout;
  assert.match(lancia(process.env), GUARDIA);
  const { NODE_TEST_CONTEXT, ...senza } = process.env;
  assert.match(lancia(senza), /libero/);
});
