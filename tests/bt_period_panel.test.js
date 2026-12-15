import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseDataItaliana, parseEtichettaPeriodo, setCustomPeriod, readTestPeriod, etichettaSembraPeriodo, VOCE_MENU_PERIODO } from '../src/core/btPeriod.js';
import { numeroItaliano, parsePannello, readPanelMetrics, ensureTesterPanel, reportSenzaTrade, eBloccoStatistiche } from '../src/core/btPanel.js';

// I testi qui sotto sono COPIATI dal pannello vero il 2026-08-11, non scritti a mente.
// La lezione del progetto: una fixture inventata che codifica la stessa assunzione del codice
// rende il test verde proprio quando il codice sbaglia.
const PANNELLO_3_TRADE = 'Statistiche chiave P&L totale−101,14USD−0,10%Massimo drawdown2.104,68USD2,06%Operazioni in guadagno33,33%1/3Profit factor0,952 PerformanceP&L cumulativoBuy and hold';
const PANNELLO_24_TRADE = 'Statistiche chiave P&L totale−5.711,60USD−5,71%Massimo drawdown6.353,52USD6,35%Operazioni in guadagno33,33%8/24Profit factor0,626 Performance';
const PANNELLO_0_TRADE = 'Statistiche chiave P&L totale−839,10USD−0,84%Massimo drawdown924,90USD0,92%Operazioni in guadagno—Profit factor— Performance';
// Catturato il 2026-08-11 su M15/30 giorni. E' il caso che ha rotto il parser: i valori POSITIVI
// hanno il prefisso "+", e senza gestirlo la riga del P&L non matcha e il profitto va a zero.
const PANNELLO_POSITIVO = 'Statistiche chiave P&L totale+2.050,75USD+2,05%Massimo drawdown2.999,01USD2,86%Operazioni in guadagno42,86%3/7Profit factor1,946 Performance';

test('numeroItaliano: punto=migliaia, virgola=decimale, meno U+2212', () => {
  assert.equal(numeroItaliano('2.104,68'), 2104.68);
  assert.equal(numeroItaliano('−0,10'), -0.10);
  assert.equal(numeroItaliano('−5.711,60'), -5711.60);
  assert.equal(numeroItaliano('—'), null);
  assert.equal(numeroItaliano(null), null);
});

test('parsePannello estrae le metriche dal testo reale del pannello', () => {
  const m = parsePannello(PANNELLO_3_TRADE);
  assert.equal(m.net_profit, -101.14);
  assert.equal(m.max_drawdown, 2104.68);
  assert.equal(m.total_trades, 3);
  assert.equal(m.winning_trades, 1);
  assert.equal(m.losing_trades, 2);
  assert.equal(m.profit_factor, 0.952);
});

test('le percentuali del PANNELLO sono percentuali e vanno divise per 100 (al contrario di reportData)', () => {
  // Il controllo che vale piu' di tutti: il backtest #525 in piattaforma, generato da questo
  // stesso stato del pannello, ha net_profit_pct = -0.0010. Se un giorno qualcuno "corregge"
  // la divisione, questo test deve diventare rosso.
  const m = parsePannello(PANNELLO_3_TRADE);
  assert.equal(m.net_profit_percent, -0.001);
  assert.equal(m.max_drawdown_percent, 0.0206);

  const m2 = parsePannello(PANNELLO_24_TRADE);
  assert.equal(m2.net_profit_percent, -0.0571);
  assert.equal(m2.max_drawdown_percent, 0.0635);
  assert.equal(m2.total_trades, 24);
  assert.ok(Math.abs(m2.percent_profitable - 0.3333) < 1e-9);
});

test('i valori POSITIVI hanno il prefisso + e devono essere letti (non finire a zero)', () => {
  const m = parsePannello(PANNELLO_POSITIVO);
  const vicino = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);
  assert.equal(m.net_profit, 2050.75);
  vicino(m.net_profit_percent, 0.0205);   // la divisione per 100 lascia artefatti float
  assert.equal(m.max_drawdown, 2999.01);
  vicino(m.max_drawdown_percent, 0.0286);
  assert.equal(m.total_trades, 7);
  assert.equal(m.winning_trades, 3);
  assert.equal(m.profit_factor, 1.946);
  // il sintomo del difetto reale: profitto vero 2,05%, registrato 0
  assert.notEqual(m.net_profit_percent, 0);
});

test('numeroItaliano regge il prefisso +', () => {
  assert.equal(numeroItaliano('+2.050,75'), 2050.75);
  assert.equal(numeroItaliano('+2,05'), 2.05);
});

test('pannello senza trade: total_trades 0, non metriche mancanti', () => {
  const m = parsePannello(PANNELLO_0_TRADE);
  assert.equal(m.total_trades, 0);
  assert.equal(m.winning_trades, 0);
  assert.equal(m.net_profit, -839.10);
  assert.equal(m.net_profit_percent, -0.0084);
});

test('readPanelMetrics degrada con un errore RIPROVABILE se il pannello non c e', async () => {
  const out = await readPanelMetrics({ evaluate: async () => ({ stato: 'assente' }) });
  assert.equal(out.success, false);
  assert.equal(out.retryable, true);
  assert.match(out.error, /riquadro delle statistiche/);
});

test('stato VUOTO del pannello = zero trade, non "pannello non pronto"', async () => {
  // Testo reale del 2026-08-11 su M5 a 3 giorni: TradingView non disegna le statistiche quando
  // nel periodo non c'e' nemmeno un trade. Scambiarlo per un pannello non pronto faceva fallire
  // la run con runtime_error invece di registrare il dato vero.
  const out = await readPanelMetrics({ evaluate: async () => ({ stato: 'vuoto' }) });
  assert.equal(out.success, true);
  assert.equal(out.empty, true);
  assert.equal(out.metrics.total_trades, 0);
  assert.notEqual(out.retryable, true);
});

test('readPanelMetrics ritorna la stessa forma di readReportFor', async () => {
  const out = await readPanelMetrics({ evaluate: async () => ({ stato: 'stats', testo: PANNELLO_24_TRADE }) });
  assert.equal(out.success, true);
  assert.equal(out.source, 'panel');
  assert.equal(out.metrics.total_trades, 24);
});

test('parseDataItaliana copre i mesi italiani abbreviati', () => {
  assert.equal(parseDataItaliana('4 ago 2026'), '2026-08-04');
  assert.equal(parseDataItaliana('3 gen 2000'), '2000-01-03');
  assert.equal(parseDataItaliana('11 dic 2025'), '2025-12-11');
  assert.equal(parseDataItaliana('pippo'), null);
});

test('parseEtichettaPeriodo legge il range REALE dall etichetta del pulsante', () => {
  assert.deepEqual(
    { from: '2026-08-04', to: '2026-08-11' },
    (({ from, to }) => ({ from, to }))(parseEtichettaPeriodo('4 ago 2026 — 11 ago 2026Esteso')),
  );
  assert.deepEqual(
    { from: '2000-01-03', to: '2026-08-11' },
    (({ from, to }) => ({ from, to }))(parseEtichettaPeriodo('3 gen 2000 — 11 ago 2026Esteso')),
  );
});

test('readTestPeriod ritorna label vuota senza esplodere se il pulsante non c e', async () => {
  const out = await readTestPeriod({ evaluate: async () => null });
  assert.deepEqual(out, { label: null, from: null, to: null });
});

test('setCustomPeriod rifiuta date non ISO senza toccare la UI', async () => {
  let toccato = false;
  const out = await setCustomPeriod('04/08/2026', '2026-08-11', {
    evaluate: async () => { toccato = true; return null; },
    mouseClick: async () => { toccato = true; },
    sleep: async () => {},
  });
  assert.equal(out.applied, false);
  assert.match(out.error, /non ISO/);
  assert.equal(toccato, false);
});

test('setCustomPeriod usa click VERI, non il click del DOM', async () => {
  // E' il difetto che ha fatto perdere piu' tempo: col .click() del DOM l'etichetta cambia ma il
  // ricalcolo non parte, quindi sembra riuscito e non lo e'.
  const clicks = [];
  const out = await setCustomPeriod('2026-08-04', '2026-08-11', {
    evaluate: async (js) => {
      if (/_paPeriodBtn/.test(js) && /getBoundingClientRect/.test(js) && /title-/.test(js)) {
        return [{ testo: 'Intervallo date personalizzato', x: 300, y: 700 }];
      }
      if (/placeholder="YYYY-MM-DD"/.test(js)) {
        return { ok: true, valori: ['2026-08-04', '2026-08-11'], submit: { x: 1100, y: 800, disabled: false } };
      }
      return '4 ago 2026 — 11 ago 2026Esteso';
    },
    mouseClick: async ({ x, y }) => { clicks.push([x, y]); },
    sleep: async () => {},
  });
  assert.deepEqual(clicks, [[300, 700], [1100, 800]]);
  assert.equal(out.applied, true);
  assert.equal(out.from, '2026-08-04');
  assert.equal(out.to, '2026-08-11');
});

test('setCustomPeriod segnala applied:false se TV applica un range diverso da quello chiesto', async () => {
  const out = await setCustomPeriod('2020-01-01', '2026-08-11', {
    evaluate: async (js) => {
      if (/title-/.test(js) && /getBoundingClientRect/.test(js)) return [{ testo: 'Intervallo date personalizzato', x: 300, y: 700 }];
      if (/placeholder="YYYY-MM-DD"/.test(js)) return { ok: true, valori: ['2020-01-01', '2026-08-11'], submit: { x: 1, y: 2 } };
      return '4 ago 2023 — 11 ago 2026Esteso'; // TV non aveva storia dal 2020
    },
    mouseClick: async () => {},
    sleep: async () => {},
  });
  assert.equal(out.applied, false);
  assert.equal(out.from, '2023-08-04');
});

// ---------------------------------------------------------------------------
// Regressione del 2026-08-11 (secondo incidente): ensureTesterPanel deduceva lo
// stato del pannello dai PIXEL, misurando per giunta l'elemento sbagliato
// (`bottom-widgetbar-handle`, alto 7px sempre). Il risultato era `h < 120` sempre
// vero e `toggleMaximize()` a ogni chiamata: la funzione che doveva garantire il
// pannello ne invertiva lo stato a ogni run. Poi il grind si fermava con "voce
// «Intervallo date personalizzato» non trovata" — e la voce c'era.
// ---------------------------------------------------------------------------

function stubPannello(stato) {
  const jsVisto = [];
  const evaluate = async (js) => {
    jsVisto.push(js);
    if (/showWidget|turnOffMaximize/.test(js) && !/isVisible:/.test(js)) return { ok: true };
    return stato;
  };
  return { evaluate, jsVisto };
}

test('ensureTesterPanel legge lo stato dal MODELLO, mai dai pixel', async () => {
  const { evaluate, jsVisto } = stubPannello({ visibile: true, mode: 'normal', altezza: 333, attivo: 'backtesting' });
  const out = await ensureTesterPanel({ evaluate, sleep: async () => {} });
  assert.equal(out.ok, true);
  assert.equal(out.altezza, 333);
  const tuttoIlJs = jsVisto.join('\n');
  // I due difetti veri, sbarrati per costruzione.
  assert.ok(!/getBoundingClientRect/.test(tuttoIlJs), 'non deve misurare pixel');
  assert.ok(!/toggleMaximize/.test(tuttoIlJs), 'toggleMaximize e\' un toggle cieco: vietato');
  assert.ok(!/bottom-widgetbar"\]|data-name="backtesting"/.test(tuttoIlJs), 'niente selettori DOM marci');
});

test('ensureTesterPanel rilegge lo stato in una evaluate SEPARATA, non nello stesso tick', async () => {
  const { evaluate, jsVisto } = stubPannello({ visibile: true, mode: 'normal', altezza: 333, attivo: 'backtesting' });
  await ensureTesterPanel({ evaluate, sleep: async () => {} });
  assert.equal(jsVisto.length, 2, 'agire e verificare devono essere due evaluate distinte');
});

test('ensureTesterPanel: pannello minimizzato = NON pronto, con il motivo vero', async () => {
  const { evaluate } = stubPannello({ visibile: true, mode: 'minimized', altezza: 0, attivo: 'backtesting' });
  const out = await ensureTesterPanel({ evaluate, sleep: async () => {} });
  assert.equal(out.ok, false);
  assert.match(out.error, /minimizzat/i);
});

test('ensureTesterPanel: tab sbagliata (pine-editor) = NON pronto', async () => {
  const { evaluate } = stubPannello({ visibile: true, mode: 'normal', altezza: 333, attivo: 'pine-editor' });
  const out = await ensureTesterPanel({ evaluate, sleep: async () => {} });
  assert.equal(out.ok, false);
  assert.match(out.error, /pine-editor/);
});

test('setCustomPeriod: bottone assente = pannello chiuso, NON "voce non trovata"', async () => {
  // E' il messaggio che ha mandato fuori strada la diagnosi il 2026-08-11.
  let clic = 0;
  const out = await setCustomPeriod('2026-08-04', '2026-08-11', {
    evaluate: async (js) => (/_paPeriodBtn/.test(js) ? { bottoneTrovato: false, voci: [] } : null),
    mouseClick: async () => { clic++; },
    sleep: async () => {},
  });
  assert.equal(out.applied, false);
  assert.equal(out.retryable, true);
  assert.match(out.error, /pannello Strategy Tester/i);
  assert.ok(!/voce del range personalizzato non trovata/.test(out.error), 'non deve incolpare il menu');
  assert.equal(clic, 0);
});

test('setCustomPeriod: voce mancante davvero -> l\'errore ELENCA le voci lette', async () => {
  const out = await setCustomPeriod('2026-08-04', '2026-08-11', {
    evaluate: async (js) => (/_paPeriodBtn/.test(js)
      ? { bottoneTrovato: true, voci: [{ testo: 'Ultimi 7 giorni', x: 1, y: 2 }, { testo: 'Storico completo', x: 1, y: 3 }] }
      : null),
    mouseClick: async () => {},
    sleep: async () => {},
  });
  assert.equal(out.applied, false);
  assert.match(out.error, /Ultimi 7 giorni \| Storico completo/);
});

// --- Il pulsante del periodo NON si riconosce dal badge "Esteso" (2026-08-11) ----------------
// Il badge e' condizionale: compare solo col Backtester esteso attivo. Misurato dal vivo su
// OANDA:EURUSD dopo un riavvio di TradingView: pulsante presente e funzionante, etichetta
// "3 mag 2026 — 11 ago 2026", nessun badge. Il grind si e' fermato sulla prima di venti run.

test('il pulsante del periodo si riconosce SENZA il badge "Esteso"', () => {
  assert.equal(etichettaSembraPeriodo('3 mag 2026 — 11 ago 2026'), true);   // il caso reale che rompeva
  assert.equal(etichettaSembraPeriodo('11 ago 2025 — 11 ago 2026Esteso'), true);
  assert.equal(etichettaSembraPeriodo('Storico completo'), true);
  assert.equal(etichettaSembraPeriodo('Ultimi 30 giorni'), true);
  assert.equal(etichettaSembraPeriodo('Intervallo grafico disponibile'), true);
});

test('non scambia per periodo gli altri pulsanti del pannello', () => {
  // Sono i pulsanti veri letti accanto a quello del periodo il 2026-08-11.
  assert.equal(etichettaSembraPeriodo('100 K USD'), false);
  assert.equal(etichettaSembraPeriodo('Livello di dettaglio predefinito'), false);
  assert.equal(etichettaSembraPeriodo('Esecuzione dello script1'), false);
  assert.equal(etichettaSembraPeriodo(''), false);
  assert.equal(etichettaSembraPeriodo(null), false);
});

// Voci COPIATE dal menu vero del periodo di test il 2026-11-15. Quel giorno TradingView aveva
// rinominato "Intervallo date personalizzato" in "Range date personalizzato": il filtro a testo
// esatto scartava la voce e il grind si fermava con period_not_applied (run 137 della sessione 34).
const MENU_PERIODO_2026_11_15 = ['Intervallo grafico disponibile', 'Ultimi 7 giorni', 'Ultimi 30 giorni',
  'Ultimi 90 giorni', 'Ultimi 365 giorni', 'Storico completo', 'Range date personalizzato'];

test('VOCE_MENU_PERIODO riconosce tutte le voci reali del menu, col nome nuovo e col vecchio', () => {
  for (const v of MENU_PERIODO_2026_11_15) assert.ok(VOCE_MENU_PERIODO.test(v), `scartata: ${v}`);
  assert.ok(VOCE_MENU_PERIODO.test('Intervallo date personalizzato'), 'nome di prima di novembre 2026');
  // Le altre etichette del DOM (nomi di indicatori, "Periodo di test") non devono entrare.
  for (const v of ['Periodo di test', 'NDQ Box Strategy', 'TVC', 'Liquidity Clusters']) {
    assert.ok(!VOCE_MENU_PERIODO.test(v), `presa per errore: ${v}`);
  }
});

test('setCustomPeriod: il filtro iniettato nel browser e\' lo stesso VOCE_MENU_PERIODO', async () => {
  let iniettato = null;
  const evaluate = async (js) => {
    if (/getBoundingClientRect/.test(js) && /title-/.test(js)) { iniettato = js; return { bottoneTrovato: true, voci: [] }; }
    return null;
  };
  await setCustomPeriod('2020-01-01', '2023-12-08', { evaluate, mouseClick: async () => {}, sleep: async () => {} });
  assert.ok(iniettato, 'il JS del menu non e\' stato iniettato');
  assert.ok(iniettato.includes(String(VOCE_MENU_PERIODO)), 'il JS iniettato usa un filtro diverso');
  // Il JS deve restare valido: niente escape raddoppiati nel passaggio regex -> stringa.
  const re = new Function(`return ${String(VOCE_MENU_PERIODO)};`)();
  assert.ok(re.test('Range date personalizzato') && re.test('Ultimi 30 giorni'));
});

// Regressione del 2026-11-15 (sessione 34): TradingView aveva riaperto il tester sulla scheda
// "Trade" (Lista operazioni). Il blocco "Statistiche chiave" non c'era e il grind si e' fermato
// due volte con runtime_error. Gli id delle schede sono COPIATI dal DOM vero quel giorno.
function eseguiNelFintoDom(js, { selezionata }) {
  const tab = { _sel: selezionata, clic: 0, getAttribute(n) { return n === 'aria-selected' ? String(this._sel) : null; },
    click() { this.clic++; this._sel = true; } };
  const document = {
    querySelectorAll: () => [],
    querySelector: () => null,
    getElementById: (id) => (id === 'Strategy report' ? tab : null),
  };
  const risultato = new Function('document', `return ${js.trim()};`)(document);
  return { risultato, tab };
}

test('readPanelMetrics: su scheda "Trade" seleziona "Metriche" e chiede di riprovare', async () => {
  let js = null;
  const out = await readPanelMetrics({ evaluate: async (codice) => { js = codice; return eseguiNelFintoDom(codice, { selezionata: false }).risultato; } });
  const { tab } = eseguiNelFintoDom(js, { selezionata: false });
  assert.equal(tab.clic, 1, 'deve cliccare la scheda Metriche');
  assert.equal(out.success, false);
  assert.equal(out.retryable, true, 'il chiamante deve rileggere dopo il ridisegno');
  assert.match(out.error, /Metriche/);
});

test('readPanelMetrics: scheda Metriche gia\' attiva -> nessun click, messaggio di sempre', async () => {
  let tabVisto = null;
  const out = await readPanelMetrics({ evaluate: async (codice) => { const r = eseguiNelFintoDom(codice, { selezionata: true }); tabVisto = r.tab; return r.risultato; } });
  assert.equal(tabVisto.clic, 0, 'non deve fare toggle su una scheda gia\' giusta');
  assert.equal(out.retryable, true);
  assert.match(out.error, /non ancora disponibile/);
});

// ── Zero trade riconosciuto DAI DATI, non dalla frase (prova dal vivo del 2026-12-04) ──
//
// Campagna locale n. 5, prova 229: «Abilita long» spento con «Abilita short» gia' spento. Il tester
// mostrava un testo che la sola espressione sulle frasi non riconosce, lo stato usciva `assente`
// e la prova si chiudeva `runtime_error` invece di `zero_trades`. Testo e modello qui sotto sono
// COPIATI dal tester vero il 2026-12-04 (TVC:DJI 15m, periodo 2018-01-01 → 2024-09-10, esteso).
const TESTER_SENZA_TRADE_2026_12_04 = '1 gen 2018 — 10 set 2024 Esteso 100 K USD Livello di dettaglio predefinito Esecuzione dello script 1 Per visualizzare il report sulla strategia è necessario effettuare delle operazioniCon le impostazioni attuali, questa strategia non ha effettuato alcuna operazione. Prova a modificare il simbolo, il timeframe, il capitale iniziale o la dimensione dell\'ordine.Attenzione! I trade nel backtesting esteso compaiono solo nella scheda Report strategia e non vengono visualizzate sul grafico. Scopri di più Chiudi';

/** Il modello del tester come l'ha esposto TradingView il 2026-12-04 (richiesta 66, stato 2). */
function modelloDel0412({ stato = 2, totalTrades = 0, trades = [], totalOpenTrades = 0,
  da = 1514903400000, a = 1725911100000, chiestoDa = 1514764800000, chiestoA = 1726012800000, deep = true } = {}) {
  return {
    _isDeepBacktesting: deep,
    _deepBacktestingManager: {
      _requestId: 66, _fromDate: chiestoDa, _toDate: chiestoA,
      _statusDeepBacktesting: { value: () => ({ type: stato }) },
      _reportDataDeepBacktesting: { value: () => ({
        trades, filledOrders: [],
        performance: { all: { totalTrades, totalOpenTrades, netProfit: 0, totalProfit: 0 }, sharpeRatio: null },
        settings: { dateRange: { backtest: { from: da, to: a }, trade: { from: null, to: null } } },
      }) },
    },
  };
}

/** Una pagina col solo contenitore del tester: niente «Statistiche chiave», niente schede. */
function paginaTester({ testo = TESTER_SENZA_TRADE_2026_12_04, modello = null } = {}) {
  const pan = { textContent: testo, children: [], querySelectorAll: () => [] };
  if (modello) {
    // Il modello sta in uno hook di un antenato, come dal vivo: non nel primo nodo.
    const antenato = { memoizedState: { memoizedState: null, next: { memoizedState: modello, next: null } }, return: null };
    pan.__reactFiber$finto = { memoizedState: null, return: antenato };
  }
  const document = {
    querySelectorAll: () => [],
    querySelector: (sel) => (/backtesting/.test(sel) ? pan : null),
    getElementById: () => null,
  };
  return async (js) => new Function('document', `return ${js.trim()};`)(document);
}

test('tester senza nessun trade (schermata del 2026-12-04): zero trade, non pannello assente', async () => {
  const out = await readPanelMetrics({ evaluate: paginaTester({ modello: modelloDel0412() }) });
  assert.equal(out.success, true, `letto come errore: ${out.error}`);
  assert.equal(out.empty, true);
  assert.equal(out.source, 'panel');
  assert.deepEqual(out.metrics, { total_trades: 0, winning_trades: 0, losing_trades: 0 });
});

test('zero trade dai dati: una richiesta ancora in volo non prova niente (il report e\' quello di prima)', async () => {
  const out = await readPanelMetrics({ evaluate: paginaTester({ modello: modelloDel0412({ stato: 1 }) }) });
  assert.equal(out.success, false);
  assert.equal(out.retryable, true);
});

test('zero trade dai dati: un report con dei trade non e\' un tester vuoto', async () => {
  const conTrade = modelloDel0412({ totalTrades: 12, trades: new Array(12).fill({}) });
  const out = await readPanelMetrics({ evaluate: paginaTester({ modello: conTrade }) });
  assert.equal(out.success, false);
  assert.equal(out.retryable, true);
  // Un trade ancora aperto e nessuno chiuso: TradingView disegna le statistiche, non e' "vuoto".
  const soloAperto = modelloDel0412({ totalOpenTrades: 1 });
  const out2 = await readPanelMetrics({ evaluate: paginaTester({ modello: soloAperto }) });
  assert.equal(out2.success, false);
});

test('zero trade dai dati: il report di un altro periodo non si presta', async () => {
  // Report fermo al 2026 mentre il periodo chiesto finisce nel 2024.
  const altroPeriodo = modelloDel0412({ da: 1698845400000, a: 1796330700000 });
  const out = await readPanelMetrics({ evaluate: paginaTester({ modello: altroPeriodo }) });
  assert.equal(out.success, false);
  assert.equal(out.retryable, true);
});

test('modello del tester non leggibile: resta l\'errore riprovabile, e dice cosa mostra il pannello', async () => {
  const out = await readPanelMetrics({ evaluate: paginaTester({ modello: null }) });
  assert.equal(out.success, false);
  assert.equal(out.retryable, true);
  assert.match(out.error, /non ancora disponibile/);
  assert.match(out.error, /non ha effettuato alcuna operazione/, 'l\'errore deve riportare il testo vero del pannello');
});

test('reportSenzaTrade: solo un report pronto, del periodo chiesto, con zero trade chiusi e aperti', () => {
  const buono = { stato: 2, total_trades: 0, open_trades: 0, righe: 0, da: 1514903400000, a: 1725911100000, chiesto_da: 1514764800000, chiesto_a: 1726012800000 };
  assert.equal(reportSenzaTrade(buono), true);
  assert.equal(reportSenzaTrade(null), false);
  assert.equal(reportSenzaTrade({ ...buono, stato: 3 }), false, 'richiesta in errore');
  assert.equal(reportSenzaTrade({ ...buono, stato: null }), false, 'nessuna richiesta estesa');
  assert.equal(reportSenzaTrade({ ...buono, total_trades: null }), false, 'conteggio non numerico');
  assert.equal(reportSenzaTrade({ ...buono, righe: 3 }), false);
  assert.equal(reportSenzaTrade({ ...buono, chiesto_da: null }), false, 'periodo chiesto non leggibile');
});

// ── Il riquadro senza titolo (2026-12-15) ──
//
// TradingView ha tolto il titolo «Statistiche chiave» dal pannello: il riquadro e le sue voci ci
// sono ancora, ma la lettura lo cercava per titolo e ogni backtest usciva `metrics_unreadable`.
// Testo COPIATO dal pannello vero il 2026-12-15 (TVC:NDQ 15m, backtest locale 324).
const PANNELLO_2026_12_15 = 'P&L totale+168.844,41USD+168,84%Massimo drawdown16.877,85USD6,59%Operazioni in guadagno46,70%2672/5722Profit factor1,254';

/** Una pagina coi soli div dati, nell'ordine del documento (il contenitore prima del contenuto). */
function paginaConDiv(divs) {
  const nodi = divs.map(({ testo, figli = 4 }) => ({ textContent: testo, children: new Array(figli).fill({}) }));
  const document = { querySelectorAll: () => nodi, querySelector: () => null, getElementById: () => null };
  return async (js) => new Function('document', `return ${js.trim()};`)(document);
}

test('pannello del 2026-12-15, senza il titolo: le metriche si leggono', async () => {
  const out = await readPanelMetrics({ evaluate: paginaConDiv([
    { testo: `1 gen 2018 — 10 set 2024 Esteso 100 K USD ${PANNELLO_2026_12_15} PerformanceP&L cumulativo` },
    { testo: PANNELLO_2026_12_15 },
    { testo: 'P&L totale+168.844,41USD+168,84%' },
  ]) });
  assert.equal(out.success, true, `non letto: ${out.error}`);
  assert.equal(out.source, 'panel');
  assert.equal(out.metrics.net_profit, 168844.41);
  assert.ok(Math.abs(out.metrics.net_profit_percent - 1.6884) < 1e-9);
  assert.equal(out.metrics.max_drawdown, 16877.85);
  assert.equal(out.metrics.total_trades, 5722);
  assert.equal(out.metrics.winning_trades, 2672);
  assert.equal(out.metrics.profit_factor, 1.254);
});

test('il pannello col titolo di prima si legge ancora, anche a zero trade', async () => {
  const pieno = await readPanelMetrics({ evaluate: paginaConDiv([{ testo: PANNELLO_24_TRADE }]) });
  assert.equal(pieno.metrics.total_trades, 24);
  const zero = await readPanelMetrics({ evaluate: paginaConDiv([{ testo: PANNELLO_0_TRADE }]) });
  assert.equal(zero.metrics.total_trades, 0);
});

test('eBloccoStatistiche: servono tutte le voci, e non il contenitore di mezza pagina', () => {
  assert.equal(eBloccoStatistiche(PANNELLO_2026_12_15, 4), true);
  assert.equal(eBloccoStatistiche(PANNELLO_2026_12_15, 30), false);
  assert.equal(eBloccoStatistiche('P&L totale+168.844,41USD+168,84%', 2), false);
  assert.equal(eBloccoStatistiche('PerformanceP&L cumulativoBuy and hold', 2), false);
  assert.equal(eBloccoStatistiche(null, 2), false);
});
