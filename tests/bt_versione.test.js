import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {
  normalizzaCodice, verificaVersione, caricaVersione, portaVersione, controllaVersione,
} from '../src/core/btVersione.js';
import { makeApi } from '../src/core/pinealgos.js';
import { segnoNellaPagina } from '../src/core/btDeep.js';

const ID = 'USER;abc123';
const V16 = '//@version=6\nstrategy("S")\nplot(close)\n';
const V17 = '//@version=6\nstrategy("S")\nx = input.bool(true, "Breakeven")\nplot(close)\n';

/**
 * Una pagina TradingView finta su cui gira il codice VERO che il modulo inietta (vm, non stub delle
 * letture): facade con le versioni salvate, studi sul grafico, insertStudy e removeEntity.
 */
function pagina({
  salvate = { '1.0': 'vecchio', '2.0': V16, '3.0': V17 }, inserisci = 'giusta', facade = 'ok', caricamenti = 2, listaOk = true,
  suGrafico = [{ id: 'old', script_id: ID, ver: '3.0' }], togliVecchio = true, dopoAttese = 0, stato = null,
  mutoPer = Infinity, altroCodice = null, durante = null, attesaBreve = false, aMano = null, statoVecchio = null, valoriVecchio = null, proprietaNuovo = 'pyramiding', dopoTolto = null, defval = null, nomeScript = 'S', soloLogicaVecchio = false,
} = {}) {
  const visto = { get: [], inserite: [], tolti: [] };
  const crea = ({ id, script_id, ver, nome = 'S', strategia = true }) => {
    let resta = caricamenti;
    let piramide = id === 'old' ? 5 : 1;
    let rr = 2;
    const st = {
      id: () => id,
      metaInfo: () => ({ scriptIdPart: script_id, description: nome, pine: ver ? { version: ver } : undefined, inputs: defval === null ? undefined : [{ id: 'in_0', type: 'float', defval }, { id: 'in_1', type: 'integer', defval: 9 }] }),
      isLoading: () => { if (resta > 0) { resta -= 1; return true; } return false; },
      status: () => (id === 'old' && statoVecchio ? { type: 3, errorDescription: { error: statoVecchio } } : stato && id !== 'old' ? { type: 3, errorDescription: { error: stato } } : { type: 0 }),
      getInputsInfo: () => (id === 'old' && soloLogicaVecchio ? [{ id: 'in_0', name: 'RR', type: 'float', group: 'G' }] : [{ id: 'in_0', name: 'RR', type: 'float', group: 'G' }, { id: 'in_1', name: id === 'old' ? 'pyramiding' : proprietaNuovo, type: 'integer' }]),
      getInputValues: () => (id === 'old' && valoriVecchio) || [{ id: 'in_0', value: rr }, { id: 'in_1', value: piramide }],
      imposta: (v) => { piramide = v; }, impostaRR: (v) => { rr = v; },
      ...(strategia && { reportData: () => null }),
    };
    st._study = st;
    return st;
  };
  let studi = suGrafico.map(crea);
  let n = 0;
  let sparisce = false;
  const chart = {
    getAllStudies: () => { if (!listaOk) throw new Error('x'); return studi.map((s) => { let name = null; try { name = s.metaInfo().description; } catch { /* a meta' */ } return { id: s.id(), name }; }); },
    getStudyById: (id) => {
      if (sparisce && id === 'old' && --dopoAttese < 0) studi = studi.filter((x) => x.id() !== 'old');
      const s = studi.find((x) => x.id() === id); if (!s) throw new Error('no study');
      return s;
    },
    removeEntity: (id) => {
      visto.tolti.push(id);
      if (id === 'old' && (!togliVecchio || dopoAttese)) { sparisce = togliVecchio; return; }
      studi = studi.filter((s) => s.id() !== id);
      // Cio' che succede al grafico subito dopo che la vecchia se n'e' andata.
      if (id === 'old' && dopoTolto === 'elenco giu') listaOk = false;
      if (id === 'old' && dopoTolto === 'sparisce anche la nuova') studi = [];
    },
    _chartWidget: {
      model: () => ({ model: () => ({ dataSources: () => studi }) }),
      insertStudy: async (cosa) => {
        visto.inserite.push({ ...cosa });
        if (inserisci === 'null') return null;
        if (inserisci === 'errore') throw new Error('limite di studi');
        const aggiungi = () => {
          n += 1;
          const s = crea({ id: `new${n}`, script_id: cosa.pineId, ver: inserisci === 'altra' ? '3.0' : cosa.pineVersion });
          studi.push(s);
          return s;
        };
        if (aMano) studi.push(crea(aMano)); // un indicatore messo da una persona nello stesso momento
        if (inserisci === 'appesa') {
          const s = aggiungi();
          const vera = s.metaInfo;
          let letture = 0;
          s.metaInfo = () => { if ((letture += 1) <= mutoPer) throw new Error('non pronto'); return vera(); };
          return new Promise(() => {});
        }
        if (inserisci === 'tardi') { await new Promise((r) => setTimeout(r, 60)); return aggiungi(); }
        const s = aggiungi();
        return inserisci === 'orfano' ? null : s; // orfano: aggiunto al grafico, ma senza dirlo
      },
    },
  };
  const fetch = async (url) => {
    if (facade === 'giu') throw new Error('Failed to fetch');
    if (url.includes('/list/')) return { ok: true, status: 200, json: async () => [{ scriptIdPart: 'USER;altro', scriptName: 'Altro', version: '1.0' }, { scriptIdPart: ID, scriptName: nomeScript, version: `${Object.keys(salvate).length}.0` }] };
    const [, id, v] = /\/get\/([^/]+)\/([^/]+)$/.exec(url);
    visto.get.push(v);
    // Cio' che una persona fa al grafico mentre la ricerca legge gli script.
    if (durante === 'tolta') studi = studi.filter((s) => s.id() !== 'old');
    if (durante === 'copia' && !studi.some((s) => s.id() === 'copia')) studi.push(crea({ id: 'copia', script_id: ID, ver: '3.0' }));
    if (facade === 'appesa') return new Promise(() => {});
    if (altroCodice && decodeURIComponent(id) === 'USER;altro') return { ok: true, status: 200, json: async () => ({ source: altroCodice }) };
    if (decodeURIComponent(id) !== ID || !(v in salvate)) return { ok: false, status: 404, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => ({ source: salvate[v] }) };
  };
  const window = { TradingViewApi: { _activeChartWidgetWV: { value: () => chart } } };
  const ctx = vm.createContext({ window, fetch, setTimeout: attesaBreve ? (f, ms) => setTimeout(f, ms / 1000) : setTimeout, clearTimeout, encodeURIComponent });
  return {
    visto, chart, studi: () => studi.map((s) => [s.id(), s.metaInfo().pine?.version]),
    evaluate: async (expr) => { const r = await vm.runInContext(expr, ctx); return r === undefined ? undefined : JSON.parse(JSON.stringify(r)); },
  };
}

function deps(p, code = V16) {
  let t = 0;
  return {
    api: { versionCode: async (id) => ({ id, version_number: '1.6.0', code }) },
    evaluate: p.evaluate, sleep: async (ms) => { t += ms; }, now: () => t,
    setInputs: async ({ entity_id, inputs }) => { p.chart.getStudyById(entity_id).imposta(inputs.in_1); return { missing: [] }; },
  };
}
const CARICA = { script_id: ID, version_id: 16, entity_id: 'old' };

test('normalizzaCodice: a capo, spazi in fondo alle righe e righe vuote in coda non contano; il resto si', () => {
  assert.equal(normalizzaCodice('a  \r\n  b\t\r\n\r\n\n'), 'a\n  b');
  assert.notEqual(normalizzaCodice('a\n  b'), normalizzaCodice('a\nb'), 'il rientro in Pine e codice');
});

test('codici uguali salvo gli a capo → ok:true, e legge proprio la versione che e sul grafico', async () => {
  const p = pagina({ suGrafico: [{ id: 'old', script_id: ID, ver: '2.0' }] });
  const r = await verificaVersione({ entity_id: 'old', version_id: 16 }, deps(p, `${V16.replace(/\n/g, '\r\n')}\r\n`));
  assert.deepEqual([r.ok, r.script_id, r.tv_version, r.atteso.version_number], [true, ID, '2.0', '1.6.0']);
  assert.deepEqual(p.visto.get, ['2.0']);
});

test('codici diversi → ok:false, e il codice non esce nel risultato', async () => {
  const r = await verificaVersione({ entity_id: 'old', version_id: 16 }, deps(pagina()));
  assert.equal(r.ok, false);
  assert.equal(r.trovato.tv_version, '3.0');
  assert.doesNotMatch(JSON.stringify(r), /plot\(/);
});

test('codice non leggibile da una delle due parti → ok:null col motivo, mai un eccezione', async () => {
  const conApi = (api) => ({ ...deps(pagina()), api });
  const casi = {
    'facade giu': deps(pagina({ facade: 'giu' })),
    'versione assente (404)': deps(pagina({ suGrafico: [{ id: 'old', script_id: ID, ver: '9.0' }] })),
    'studio senza script': deps(pagina({ suGrafico: [{ id: 'old', script_id: null, ver: null }] })),
    'studio non trovato': deps(pagina({ suGrafico: [] })),
    'pagina giu': { ...deps(pagina()), evaluate: async () => { throw new Error('CDP'); } },
    'codice vuoto': deps(pagina(), ''),
    'codice non visibile': conApi({ versionCode: async () => ({ code: null, motivo: 'non visibile' }) }),
    'piattaforma giu': conApi({ versionCode: async () => { throw new Error('fetch failed'); } }),
    'client senza versionCode': conApi({}),
  };
  for (const [nome, d] of Object.entries(casi)) {
    const r = await verificaVersione({ entity_id: 'old', version_id: 16 }, d);
    assert.equal(r.ok, null, nome);
    assert.ok(r.motivo, nome);
  }
});

test('caricaVersione trova la versione col codice uguale, la mette e toglie la vecchia', async () => {
  const p = pagina();
  const r = await caricaVersione(CARICA, deps(p));
  assert.deepEqual(r, { ok: true, entity_id: 'new1', script_id: ID, script_name: 'S', tv_version: '2.0', version_number: '1.6.0' });
  assert.deepEqual(p.visto.get, ['3.0', '2.0'], 'dalla piu nuova, e si ferma alla prima uguale');
  assert.deepEqual(p.visto.inserite, [{ type: 'pine', pineId: ID, pineVersion: '2.0' }]);
  assert.deepEqual(p.studi(), [['new1', '2.0']]);
});

test('TradingView carica una versione diversa da quella chiesta → il nuovo si toglie, il vecchio resta', async () => {
  const p = pagina({ inserisci: 'altra' });
  const r = await caricaVersione(CARICA, deps(p));
  assert.equal(r.ok, false);
  assert.match(r.motivo, /chiesta la versione 2\.0.*la 3\.0/);
  assert.deepEqual(p.studi(), [['old', '3.0']]);
});

test('inserimento fallito, in ogni modo → il vecchio resta e non rimane nessun doppione', async () => {
  for (const inserisci of ['null', 'errore', 'orfano', 'tardi']) {
    const p = pagina({ inserisci });
    const r = await caricaVersione(CARICA, { ...deps(p), ...(inserisci === 'tardi' && { timeoutMs: 10 }) });
    assert.equal(r.ok, false, inserisci);
    await new Promise((s) => setTimeout(s, inserisci === 'tardi' ? 120 : 0));
    assert.deepEqual(p.studi(), [['old', '3.0']], inserisci);
  }
});

test('la versione nuova non finisce di caricarsi, o e in errore → si toglie e resta la vecchia', async () => {
  for (const opz of [{ caricamenti: Infinity }, { stato: "Can't parse pine" }]) {
    const p = pagina(opz);
    assert.equal((await caricaVersione(CARICA, deps(p))).ok, false);
    assert.deepEqual(p.studi(), [['old', '3.0']]);
  }
});

test('la vecchia non si toglie → si toglie la nuova: mai due strategie con lo stesso titolo', async () => {
  const p = pagina({ togliVecchio: false });
  assert.equal((await caricaVersione(CARICA, deps(p))).ok, false);
  assert.deepEqual(p.studi(), [['old', '3.0']]);
});

test('la vecchia sparisce con un attimo di ritardo → resta la nuova, non un grafico vuoto', async () => {
  const p = pagina({ dopoAttese: 3 });
  assert.equal((await caricaVersione(CARICA, deps(p))).ok, true);
  assert.deepEqual(p.studi(), [['new1', '2.0']]);
});

test('nessuna versione col codice, elenco degli studi illeggibile o facade giu → non si inserisce niente', async () => {
  for (const [p, code] of [[pagina(), 'altro codice'], [pagina({ listaOk: false }), V16], [pagina({ facade: 'giu' }), V16]]) {
    assert.equal((await caricaVersione(CARICA, deps(p, code))).ok, false);
    assert.equal(p.visto.inserite.length, 0);
  }
});

test('la ricerca ha un tetto: le ultime 50 versioni', async () => {
  const p = pagina({ salvate: Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`${i + 1}.0`, `codice ${i}`])) });
  const r = await caricaVersione(CARICA, deps(p));
  assert.equal(p.visto.get.length, 51, '50 dello script, e l\'ultima dell\'altro');
  assert.match(r.motivo, /ultime 50 versioni/);
});

test('con mantieni_proprieta passano le Proprieta del grafico, non gli input di logica', async () => {
  const p = pagina();
  const d = deps(p);
  const scritti = [];
  const vero = d.setInputs;
  d.setInputs = async (a) => { scritti.push(a); return vero(a); };
  assert.equal((await caricaVersione({ ...CARICA, mantieni_proprieta: true }, d)).ok, true);
  assert.deepEqual(scritti, [{ entity_id: 'new1', inputs: { in_1: 5 } }]);

  const q = pagina();
  const nonApplica = { ...deps(q), setInputs: async () => ({ missing: [] }) };
  assert.equal((await caricaVersione({ ...CARICA, mantieni_proprieta: true }, nonApplica)).ok, false);
  assert.deepEqual(q.studi(), [['old', '3.0']]);
});

test('portaVersione: uguale → niente; non verificabile → avviso; caricata → lo dice; fallita → rimedio', async () => {
  const prova = async (v, c) => {
    const note = [];
    let caricate = 0;
    const r = await portaVersione({ entity_id: 'old', versione: { id: 16, version_number: '1.6.0' }, soggetto: 'Il backtest è' }, {
      nota: async (m) => { note.push(m); }, verificaVersione: async () => v, caricaVersione: async () => { caricate += 1; return c; },
    });
    return { r, note, caricate };
  };
  assert.deepEqual(await prova({ ok: true }), { r: { entity_id: 'old' }, note: [], caricate: 0 });

  const ignota = await prova({ ok: null, motivo: 'facade giu' });
  assert.equal(ignota.r.entity_id, 'old');
  assert.match(ignota.r.avviso, /1\.6\.0.*facade giu/);
  assert.deepEqual([ignota.note.length, ignota.caricate], [1, 0]);

  const ok = await prova({ ok: false, script_id: ID, tv_version: '3.0' }, { ok: true, entity_id: 'new1', tv_version: '2.0' });
  assert.deepEqual(ok.r, { entity_id: 'new1', caricata: { version_number: '1.6.0', tv_version: '2.0', tv_version_prima: '3.0', entity_id: 'new1' } });
  assert.match(ok.note.at(-1), /adesso c'è la 1\.6\.0/);

  const no = await prova({ ok: false, script_id: ID, tv_version: '3.0' }, { ok: false, motivo: 'nessuna versione ha quel codice', assente: true });
  assert.match(no.r.errore, /^Il backtest è della 1\.6\.0, sul grafico c'è un altro codice\..*nessuna versione ha quel codice.*Cosa fare/);
});

test('bt_check_version: senza entity_id prende la sola strategia sul grafico, con due chiede quale; non tocca niente', async () => {
  const p = pagina({ suGrafico: [{ id: 'vol', script_id: null, ver: null, strategia: false }, { id: 'old', script_id: ID, ver: '3.0' }] });
  const r = await controllaVersione({ version_id: 16 }, deps(p));
  assert.deepEqual([r.success, r.ok, r.entity_id], [true, false, 'old']);
  assert.deepEqual([p.visto.inserite.length, p.visto.tolti.length], [0, 0]);

  const due = pagina({ suGrafico: [{ id: 'a', script_id: ID, ver: '3.0' }, { id: 'b', script_id: ID, ver: '2.0' }] });
  await assert.rejects(controllaVersione({ version_id: 16 }, deps(due)), /entity_id/);
  await assert.rejects(controllaVersione({ version_id: 16 }, deps(pagina({ suGrafico: [] }))), /Nessuna strategia/);
});

test('versionCode: il token va solo alla stessa origine della piattaforma; senza codice → null col motivo', async () => {
  const via = async (code_url, status = 200) => {
    const scaricati = [];
    const api = makeApi({ base: 'https://a.test', token: 'T', fetchImpl: async (url, o) => {
      if (url === 'https://a.test/api/v1/versions/16') return { ok: true, status: 200, json: async () => ({ data: { id: 16, version_number: '1.6.0', code_url } }) };
      scaricati.push([url, o.headers.Authorization ?? null, o.redirect ?? 'follow']);
      return { ok: status === 200, status, text: async () => V16 };
    } });
    return { r: await api.versionCode(16), scaricati };
  };
  const stessa = await via('https://a.test/codice?signature=x');
  assert.deepEqual([stessa.r.version_number, stessa.r.code], ['1.6.0', V16]);
  assert.deepEqual(stessa.scaricati, [['https://a.test/codice?signature=x', 'Bearer T', 'follow']]);

  // Altro host, altro schema, altra porta, un host che comincia allo stesso modo: mai il token.
  for (const url of ['https://b.test/c', 'http://a.test/c', 'https://a.test:8443/c', 'https://a.test.evil.test/c', 'https://a.test@evil.test/c']) {
    const { r, scaricati } = await via(url);
    assert.deepEqual([r.code, scaricati], [V16, [[url, null, 'follow']]], url);
  }
  for (const url of [null, '/api/v1/versions/16/code', 'non un url']) {
    const { r, scaricati } = await via(url);
    assert.deepEqual([r.code, scaricati.length], [null, 0], String(url));
    assert.ok(r.motivo, String(url));
  }
  const negato = await via('https://a.test/codice', 403);
  assert.equal(negato.r.code, null);
  assert.match(negato.r.motivo, /403/);

  // La rete che cade: il link firmato non deve finire nei messaggi.
  const giu = makeApi({ base: 'https://a.test', token: 'T', fetchImpl: async (url) => {
    if (url.includes('/api/v1/versions/')) return { ok: true, status: 200, json: async () => ({ data: { id: 16, version_number: '1.6.0', code_url: 'https://a.test/codice?signature=segreta' } }) };
    throw new Error('fetch failed https://a.test/codice?signature=segreta');
  } });
  const caduta = await giu.versionCode(16);
  assert.deepEqual([caduta.code, caduta.version_number], [null, '1.6.0']);
  assert.match(caduta.motivo, /non si è scaricato/);
  assert.doesNotMatch(caduta.motivo, /segreta|https?:/);
});

const CON_PROPRIETA = { ...CARICA, mantieni_proprieta: true };

test('una Proprieta non letta o che la versione nuova non ha → non si carica, e si dice quale', async () => {
  for (const [opz, atteso] of [
    [{ valoriVecchio: [{ id: 'in_0', value: 2 }] }, /non riesco a leggere.*pyramiding/],
    [{ proprietaNuovo: 'Margin Long' }, /non ha.*pyramiding/],
  ]) {
    const p = pagina(opz);
    const r = await caricaVersione(CON_PROPRIETA, deps(p));
    assert.equal(r.ok, false);
    assert.match(r.motivo, atteso);
    assert.deepEqual(p.studi(), [['old', '3.0']]);
  }
});

test('valori delle Proprieta\' che non si leggono, con lo studio sano o sparito → ci si ferma, niente Proprieta\' del codice', async () => {
  const p = pagina({ valoriVecchio: [] });
  const r = await caricaVersione(CON_PROPRIETA, deps(p));
  assert.equal(r.ok, false);
  assert.match(r.motivo, /non riesco a leggere le Proprietà/);
  assert.deepEqual([p.visto.inserite.length, p.studi()], [0, [['old', '3.0']]]);
});

test('elenco delle Proprieta\' vuoto (valori si, Proprieta no) → illeggibili: ci si ferma, niente Proprieta\' del codice', async () => {
  const p = pagina({ soloLogicaVecchio: true });
  const r = await caricaVersione(CON_PROPRIETA, deps(p));
  assert.equal(r.ok, false);
  assert.match(r.motivo, /non riesco a leggere le Proprietà/);
  assert.deepEqual([p.visto.inserite.length, p.studi()], [0, [['old', '3.0']]]);
});

test('strategia vecchia in errore → le Proprieta non passano, anche se si leggono, e si dice', async () => {
  for (const opz of [{ statoVecchio: "Can't parse pine" }, { statoVecchio: "Can't parse pine", valoriVecchio: [] }]) {
    const p = pagina(opz);
    const d = { ...deps(p), setInputs: async () => { throw new Error('non si scrive niente'); } };
    const r = await caricaVersione(CON_PROPRIETA, d);
    assert.deepEqual([r.ok, r.proprieta_default], [true, true], JSON.stringify(r));
    assert.deepEqual(p.studi(), [['new1', '2.0']]);
  }
  const note = [];
  const r = await portaVersione({ entity_id: 'old', versione: { id: 16, version_number: '1.6.0' }, soggetto: 'La misura è', mantieni_proprieta: true }, {
    nota: async (m) => { note.push(m); }, verificaVersione: async () => ({ ok: false, script_id: ID, tv_version: '3.0' }),
    caricaVersione: async () => ({ ok: true, entity_id: 'new1', tv_version: '2.0', proprieta_default: true }),
  });
  assert.equal(r.caricata.proprieta_default, true);
  assert.match(note.at(-1), /Proprietà.*quelle scritte nel codice/);
});

test('tolta la vecchia, se il grafico non conferma non si toglie anche la nuova, e si dice cosa e rimasto', async () => {
  const cieco = pagina({ dopoTolto: 'elenco giu' });
  const r = await caricaVersione(CARICA, deps(cieco));
  assert.equal(r.ok, false);
  assert.match(r.motivo, /non riesco a rileggere gli studi/);
  assert.deepEqual(cieco.studi(), [['new1', '2.0']]);

  const vuoto = await caricaVersione(CARICA, deps(pagina({ dopoTolto: 'sparisce anche la nuova' })));
  assert.equal(vuoto.ok, false);
  assert.match(vuoto.motivo, /non c'è più nessuna delle due/);
});

test('la vecchia non si legge ma e ancora sul grafico → non vale come tolta', async () => {
  const p = pagina({ togliVecchio: false });
  const vero = p.chart.getStudyById;
  p.chart.getStudyById = (id) => { if (id === 'old' && p.visto.tolti.includes('old')) throw new Error('illeggibile'); return vero(id); };
  assert.equal((await caricaVersione(CARICA, deps(p))).ok, false);
  assert.deepEqual(p.studi(), [['old', '3.0']]);
});

test('Proprieta leggibili ma tester fermo su Can t parse pine → non passano; con un altro rifiuto si', async () => {
  for (const [error, passano] of [["Can't parse pine", false], ['not_allowed', true]]) {
    const p = pagina();
    const d = deps(p);
    const scritti = [];
    const vero = d.setInputs;
    d.setInputs = async (a) => { scritti.push(a.inputs); return vero(a); };
    d.readDeepState = async () => ({ found: true, deep: true, status: 3, error, requestId: 4 });
    const r = await caricaVersione(CON_PROPRIETA, d);
    assert.deepEqual([r.ok, r.proprieta_default ?? false, scritti], [true, !passano, passano ? [{ in_1: 5 }] : []], error);
  }
});

test('normalizzaCodice: BOM, righe vuote e spazi in testa al testo non contano (la piattaforma li toglie)', () => {
  assert.equal(normalizzaCodice('\uFEFF\u200B\r\n \n  //@version=6\n  b'), '//@version=6\n  b');
  assert.notEqual(normalizzaCodice('a\n  b'), normalizzaCodice('a\nb'));
});

test('codice atteso: di un errore della piattaforma resta lo stato HTTP, non il corpo', async () => {
  const api = { versionCode: async () => { throw new Error('GET /api/v1/versions/16 → HTTP 500: <!DOCTYPE html><html>pagina lunga</html>'); } };
  const r = await verificaVersione({ entity_id: 'old', version_id: 16 }, { ...deps(pagina()), api });
  assert.match(r.motivo, /HTTP 500$/);
  assert.doesNotMatch(r.motivo, /DOCTYPE/);
});

test('rimedio a mano: in uno script nuovo, mai in quello della strategia', async () => {
  const r = await portaVersione({ entity_id: 'old', versione: { id: 16, version_number: '1.6.0' }, soggetto: 'Il backtest è' }, {
    verificaVersione: async () => ({ ok: false, script_id: ID, tv_version: '3.0' }), caricaVersione: async () => ({ ok: false, motivo: 'x', assente: true }),
  });
  assert.match(r.errore, /script nuovo.*sovrascri.*nome.*togli/);
});

// Il rimedio fa nascere uno script con un altro nome e un altro id: i controlli devono passare lo stesso.
test('codice giusto in uno script con un altro id → la verifica passa', async () => {
  const p = pagina({ suGrafico: [{ id: 'nuovo', script_id: 'USER;altro', ver: '1.0' }] });
  const vero = deps(p);
  const evaluate = async (e) => (e.includes('/get/') ? { source: V16 } : vero.evaluate(e));
  assert.equal((await verificaVersione({ entity_id: 'nuovo', version_id: 16 }, { ...vero, evaluate })).ok, true);
});

test('il carico lascia nella pagina il segno del report da provare; si legge, si toglie, e una pagina nuova non lo ha', async () => {
  for (const riferimento of [7, null]) {
    const p = pagina();
    const segno = segnoNellaPagina({ evaluate: p.evaluate });
    assert.equal(await segno.leggi('new1'), undefined);
    assert.equal((await caricaVersione({ ...CARICA, riferimento }, deps(p))).ok, true);
    assert.equal(await segno.leggi('new1'), riferimento);
    assert.equal(await segno.leggi('old'), undefined);
    await segno.metti('new1', 9);
    assert.equal(await segno.leggi('new1'), 9);
    await segno.togli('new1');
    assert.equal(await segno.leggi('new1'), undefined);
  }
  const giu = segnoNellaPagina({ evaluate: async () => { throw new Error('CDP'); } });
  assert.equal(await giu.leggi('x'), undefined);
  await giu.togli('x');
});

test('il segno c e anche se il cambio si interrompe a meta e la versione nuova resta', async () => {
  const p = pagina({ dopoTolto: 'elenco giu' });
  assert.equal((await caricaVersione({ ...CARICA, riferimento: 7 }, deps(p))).ok, false);
  assert.equal(await segnoNellaPagina({ evaluate: p.evaluate }).leggi('new1'), 7);
});

test('input di logica diversi dai default del codice: si riportano ai default, o si dice quali; con bt_apply non si guardano', async () => {
  const prova = async (opz, carica, { applica = true } = {}) => {
    const p = pagina(opz);
    const d = deps(p);
    const scritti = [];
    d.setInputs = async ({ entity_id, inputs }) => {
      scritti.push(inputs);
      const s = p.chart.getStudyById(entity_id);
      if ('in_1' in inputs) s.imposta(inputs.in_1);
      if ('in_0' in inputs && applica) s.impostaRR(inputs.in_0);
      return { missing: [] };
    };
    return { r: await caricaVersione(carica, d), scritti };
  };
  const ok = await prova({ defval: 3 }, CON_PROPRIETA);
  assert.deepEqual([ok.r.ok, ok.r.input_diversi, ok.scritti], [true, undefined, [{ in_1: 5 }, { in_0: 3 }]], JSON.stringify(ok));
  const uguali = await prova({ defval: 2 }, CON_PROPRIETA);
  assert.deepEqual([uguali.r.ok, uguali.scritti], [true, [{ in_1: 5 }]]);
  const no = await prova({ defval: 3 }, CON_PROPRIETA, { applica: false });
  assert.deepEqual([no.r.ok, no.r.input_diversi], [true, ['RR']]);
  // Un default di un altro tipo non si scrive: romperebbe lo studio.
  const tipo = await prova({ defval: 'alto' }, CON_PROPRIETA);
  assert.deepEqual([tipo.r.ok, tipo.r.input_diversi, tipo.scritti], [true, ['RR'], [{ in_1: 5 }]]);
  const apply = await prova({ defval: 3 }, CARICA);
  assert.deepEqual([apply.r.ok, 'input_diversi' in apply.r, apply.scritti], [true, false, []]);

  const note = [];
  const r = await portaVersione({ entity_id: 'old', versione: { id: 16, version_number: '1.6.0' }, soggetto: 'La misura è' }, {
    nota: async (m) => { note.push(m); }, verificaVersione: async () => ({ ok: false, script_id: ID, tv_version: '3.0' }),
    caricaVersione: async () => ({ ok: true, entity_id: 'new1', tv_version: '2.0', input_diversi: ['RR'] }),
  });
  assert.deepEqual(r.caricata.input_diversi, ['RR']);
  assert.match(note.at(-1), /valori diversi da quelli del codice.*RR/);
});

// ── Nessuna strategia sul grafico ────────────────────────────────────────────────────────────────

const INSERISCI = { nome: 'S', version_id: 16 };

test('grafico senza strategia: si aggiunge la versione col codice giusto, con le Proprieta\' del codice', async () => {
  const p = pagina({ suGrafico: [] });
  const r = await caricaVersione(INSERISCI, deps(p));
  assert.deepEqual([r.ok, r.script_id, r.tv_version, r.proprieta_default], [true, ID, '2.0', true]);
  assert.deepEqual([p.studi(), p.visto.tolti], [[['new1', '2.0']], []]);
});

test('grafico senza strategia: uno script con un altro nome vale solo per la sua ultima versione', async () => {
  const ultima = pagina({ suGrafico: [], nomeScript: 'Copia', salvate: { '1.0': 'vecchio', '2.0': V16 } });
  assert.equal((await caricaVersione(INSERISCI, deps(ultima))).ok, true);
  const vecchia = pagina({ suGrafico: [], nomeScript: 'Copia' });
  const r = await caricaVersione(INSERISCI, deps(vecchia));
  assert.match(r.motivo, /nessuno degli script salvati/);
  assert.equal(r.assente, true);
  assert.deepEqual(vecchia.visto.inserite, []);
});

test('grafico senza strategia: aggiunta sbagliata o in errore, si toglie', async () => {
  for (const extra of [{ inserisci: 'altra' }, { stato: 'rotta' }, { inserisci: 'orfano' }]) {
    const p = pagina({ suGrafico: [], ...extra });
    assert.equal((await caricaVersione(INSERISCI, deps(p))).ok, false, JSON.stringify(extra));
    assert.deepEqual(p.studi(), [], JSON.stringify(extra));
  }
});

test('grafico senza strategia: solo una ricerca completa dice che lo script non c\'e\'', async () => {
  const passeggeri = {
    'elenco non letto': [pagina({ suGrafico: [], facade: 'giu' }), {}],
    'nessuna risposta in tempo': [pagina({ suGrafico: [], inserisci: 'null' }), {}],
  };
  for (const [nome, [p]] of Object.entries(passeggeri)) {
    const r = await caricaVersione(INSERISCI, deps(p));
    assert.deepEqual([r.ok, r.assente], [false, undefined], nome);
  }
  // Un sorgente che non si legge: poteva essere quello.
  const p = pagina({ suGrafico: [], nomeScript: 'Copia' });
  const { evaluate } = p;
  p.evaluate = async (e, o) => (e.includes('/get/') ? { motivo: 'HTTP 503' } : evaluate(e, o));
  const r = await caricaVersione(INSERISCI, deps(p));
  assert.equal(r.assente, undefined);
  assert.match(r.motivo, /non si sono potuti leggere/);
  // La piattaforma che non da' il codice si distingue da TradingView.
  const giu = await caricaVersione(INSERISCI, { ...deps(pagina({ suGrafico: [] })), api: { versionCode: async () => { throw new Error('GET /x → HTTP 503: corpo'); } } });
  assert.deepEqual([giu.ok, giu.assente, giu.guasto], [false, undefined, 'platform_unreachable']);
});

test('inserimento che non risponde mai: lo studio aggiunto a meta\' si toglie, gli altri restano', async () => {
  for (const suGrafico of [[], [{ id: 'old', script_id: ID, ver: '3.0' }, { id: 'rsi', script_id: 'STD;RSI', strategia: false }]]) {
    const base = suGrafico.length ? { script_id: ID, version_id: 16, entity_id: 'old' } : INSERISCI;
    const prima = suGrafico.map((s) => s.id);
    // Dice il suo script dopo qualche lettura: e' il nostro, si toglie. Il volume aggiunto a mano resta.
    const p = pagina({ suGrafico, inserisci: 'appesa', mutoPer: 6, aMano: { id: 'vol', script_id: null, nome: 'Volume', strategia: false } });
    const r = await caricaVersione(base, { ...deps(p), timeoutMs: 30 });
    assert.equal(r.ok, false);
    assert.match(r.motivo, /nessuna risposta in tempo/);
    assert.deepEqual(p.chart.getAllStudies().map((s) => s.id), [...prima, 'vol']);
    // Non lo dice mai: non si tocca, e lo si scrive.
    const q = pagina({ suGrafico, inserisci: 'appesa' });
    const m = await caricaVersione(base, { ...deps(q), timeoutMs: 30 });
    assert.deepEqual(q.visto.tolti, []);
    assert.match(m.motivo, /non riconosco.*toglilo/);
  }
});

test('inserimento riuscito e poi rifiutato: si toglie solo lo studio inserito', async () => {
  const p = pagina({ inserisci: 'altra', aMano: { id: 'vol', script_id: null, nome: 'Volume', strategia: false } });
  const r = await caricaVersione(CARICA, deps(p));
  assert.deepEqual([r.ok, p.visto.tolti], [false, ['new1']]);
  assert.doesNotMatch(r.motivo, /non riconosco/);
});

test('la giusta non si carica: solo un codice che manca o e\' davvero un altro e\' una versione sbagliata', async () => {
  const VERSIONE = { entity_id: 'old', versione: { id: 16, version_number: '1.6.0' }, soggetto: 'La misura è', mantieni_proprieta: true };
  const prova = async (opz, { code = V16, d = {}, evaluate = null } = {}) => {
    const p = pagina(opz);
    const vero = p.evaluate;
    if (evaluate) p.evaluate = (e, o) => evaluate(e, o, vero);
    const base = { ...deps(p, code), ...d };
    const r = await portaVersione(VERSIONE, {
      verificaVersione: async () => ({ ok: false, script_id: ID, tv_version: '3.0' }),
      caricaVersione: (a) => caricaVersione(a, base),
    });
    assert.ok(r.errore);
    assert.deepEqual(p.studi(), [['old', '3.0']], 'il grafico resta com\'era');
    testi.push(r.errore);
    return [r.guasto, /Se si ripete: .*(script nuovo|controlla le Proprietà)/.test(r.errore) ? 'se si ripete' : /Cosa fare: .*script nuovo/.test(r.errore)];
  };
  const TV = ['version_not_loaded', 'se si ripete'];
  const SBAGLIATA = [undefined, true];
  const DEFINITIVA = [undefined, false];
  const testi = [];
  assert.deepEqual(await prova({ inserisci: 'tardi' }, { d: { timeoutMs: 5 } }), TV, 'nessuna risposta');
  await new Promise((s) => setTimeout(s, 80));
  assert.deepEqual(await prova({ facade: 'giu' }), TV, 'elenco non letto');
  assert.deepEqual(await prova({}, { code: 'altro', evaluate: (e, o, vero) => (e.includes('/get/') ? { motivo: 'HTTP 503' } : vero(e, o)) }), TV, 'sorgenti non letti');
  assert.deepEqual(await prova({}, { d: { api: { versionCode: async () => { throw new Error('GET /x → HTTP 503: corpo'); } } } }), ['platform_unreachable', 'se si ripete']);
  assert.deepEqual(await prova({ valoriVecchio: [{ id: 'in_0', value: 2 }] }), TV, 'una Proprieta\' che non si legge mai');
  assert.match(testi.at(-1), /Se si ripete: metti tu .*controlla le Proprietà/);
  assert.doesNotMatch(testi.at(-1), /script nuovo/);
  assert.deepEqual(await prova({}, { d: { api: { versionCode: async () => ({ code: null, motivo: 'questo utente non può vedere il codice della strategia' }) } } }), ['version_code_unavailable', false]);
  assert.match(testi.at(-1), /non può vedere.*Cosa fare: /);
  assert.deepEqual(await prova({ caricamenti: Infinity }), TV, 'non finisce di caricarsi');
  assert.deepEqual(await prova({}, { code: 'altro' }), SBAGLIATA, 'codice non salvato');
  assert.deepEqual(await prova({ inserisci: 'altra' }), DEFINITIVA, 'caricata un\'altra');
  assert.match(testi.at(-1), /ha caricato la 3\.0.*Cosa fare: .*ricarica/i);
  assert.deepEqual(await prova({ proprietaNuovo: 'Margin Long' }), DEFINITIVA, 'Proprieta\' che la versione non ha');
  assert.match(testi.at(-1), /pyramiding.*Cosa fare: .*Proprietà/);
  assert.deepEqual(await prova({ stato: 'Division by zero' }), DEFINITIVA, 'versione in errore');
  assert.match(testi.at(-1), /Division by zero.*Cosa fare: .*correggi il codice/);
});

test('la versione giusta sta in un altro script salvato: si carica quella, con le Proprieta\' del grafico', async () => {
  const p = pagina({ salvate: { '1.0': 'vecchio', '2.0': V17 }, altroCodice: V16 });
  const r = await caricaVersione(CON_PROPRIETA, deps(p));
  assert.deepEqual([r.ok, r.script_id, r.tv_version, p.studi()], [true, 'USER;altro', '1.0', [['new1', '1.0']]]);
  assert.equal(p.chart.getStudyById('new1').getInputValues()[1].value, 5);
  // Lo script tolto dai salvati non chiude la ricerca.
  const q = pagina({ suGrafico: [{ id: 'old', script_id: 'USER;tolto', ver: '3.0' }], altroCodice: V16 });
  assert.equal((await caricaVersione({ ...CARICA, script_id: 'USER;tolto' }, deps(q))).ok, true);
});

test('codice della piattaforma: vuoto o non visibile e\' definitivo, una rete che cade no', async () => {
  const con = async (versionCode) => { const r = await caricaVersione(CARICA, { ...deps(pagina()), api: { versionCode } }); return r.definitivo ?? r.guasto; };
  assert.equal(await con(async () => ({ code: '' })), 'version_code_unavailable');
  assert.equal(await con(async () => { throw new Error('GET /api/v1/versions/16 → HTTP 403: no'); }), 'version_code_unavailable');
  assert.equal(await con(async () => { throw new Error('GET /api/v1/versions/16 → HTTP 503: no'); }), 'platform_unreachable');
  const via = (status) => makeApi({ base: 'https://a.test', token: 'T', fetchImpl: async (url) => {
    if (url.includes('/api/v1/versions/')) return { ok: true, status: 200, json: async () => ({ data: { id: 16, version_number: '1.6.0', code_url: 'https://a.test/codice' } }) };
    if (!status) throw new Error('fetch failed');
    return { ok: false, status, text: async () => '' };
  } });
  assert.equal(await con((id) => via(null).versionCode(id)), 'platform_unreachable');
  assert.equal(await con((id) => via(404).versionCode(id)), 'version_code_unavailable');
});

test('il grafico cambia durante la ricerca: strategia tolta → ci si ferma; copia aggiunta da una persona → resta', async () => {
  const tolta = pagina({ durante: 'tolta' });
  const r = await caricaVersione(CON_PROPRIETA, deps(tolta));
  assert.deepEqual([r.ok, tolta.visto.inserite.length], [false, 0]);
  assert.match(r.motivo, /non è più sul grafico/);
  const copia = pagina({ durante: 'copia', inserisci: 'null' });
  assert.equal((await caricaVersione(CARICA, deps(copia))).ok, false);
  assert.deepEqual(copia.studi(), [['old', '3.0'], ['copia', '3.0']]);
});

test('presa da un altro script salvato: la nota lo nomina e la risposta porta il suo id', async () => {
  const note = [];
  const p = pagina({ salvate: { '1.0': 'vecchio', '2.0': V17 }, altroCodice: V16 });
  const porta = (q) => portaVersione({ entity_id: 'old', versione: { id: 16, version_number: '1.6.0' }, soggetto: 'La misura è', mantieni_proprieta: true }, {
    nota: async (m) => { note.push(m); }, verificaVersione: async () => ({ ok: false, script_id: ID, tv_version: '3.0' }), caricaVersione: (a) => caricaVersione(a, deps(q)),
  });
  const r = await porta(p);
  assert.equal(r.caricata.script_id, 'USER;altro');
  assert.match(note.at(-1), /dallo script «Altro»/);
  const stesso = await porta(pagina());
  assert.equal('script_id' in stesso.caricata, false);
  assert.doesNotMatch(note.at(-1), /dallo script/);
});

test('un codice che non risponde mai conta come non letto', { timeout: 5000 }, async () => {
  const r = await caricaVersione(CARICA, deps(pagina({ facade: 'appesa', attesaBreve: true })));
  assert.deepEqual([r.ok, r.assente], [false, undefined]);
  assert.match(r.motivo, /non si sono potuti leggere/);
});
