import { z } from 'zod';
import { jsonResult, rispostaErrore } from './_format.js';
import * as core from '../core/backtest.js';
import { resolveConfig, makeApi } from '../core/pinealgos.js';
import { applyBacktest } from '../core/btApply.js';
import { diagnostica } from '../core/btDiagnosi.js';
import { eseguiFase } from '../core/btFase.js';
import { misuraCampagna } from '../core/btMisura.js';
import { creaRegistro } from '../core/btRegistro.js';
import { controllaVersione } from '../core/btVersione.js';

export function registerBacktestTools(server) {
  server.tool(
    'bt_grind',
    'Esegue le run PENDING di una sessione di backtest Pine Algos senza tornare al modello a ogni passo: applica input_set, attende il ricalcolo, legge le metriche, cattura l\'equity, finalizza. Si ferma da solo su anomalia (0 trade, errore di runtime, input non applicati) e restituisce una tabella compatta.',
    {
      session_id: z.number().int().describe('Id della BacktestSession Pine Algos'),
      entity_id: z.string().optional().describe('entity_id della strategia bersaglio (da chart_get_state). Opzionale se passi strategy_name'),
      // OPZIONALI: sono solo il RIPIEGO per una run che non dichiara un periodo suo. Le run-variante
      // di costo lo portano sempre (copiato dal padre lato server), quindi il runner non li passa —
      // e finche' erano obbligatori il tool rifiutava la chiamata prima ancora di partire (misurato
      // il 2026-09-04 sul #1050: MCP error -32602 in un secondo).
      period_start: z.string().optional().describe('Inizio periodo ISO (YYYY-MM-DD), ripiego quando la run non ne ha uno proprio'),
      period_end: z.string().optional().describe('Fine periodo ISO (YYYY-MM-DD), ripiego quando la run non ne ha una propria'),
      command_id: z.number().int().optional().describe('Id del comando operatore, per postare i progress in console'),
      max_runs: z.number().int().optional().describe('Massimo di run da eseguire in questa chiamata (0 = tutte le pending)'),
      recalc_timeout_ms: z.number().int().optional().describe('Attesa massima del ricalcolo per run (default 45000)'),
      recalc_step_ms: z.number().int().optional().describe('Passo di campionamento di isLoading (default 250; la finestra di ricalcolo misurata dura ~1,1 s)'),
      recalc_start_grace_ms: z.number().int().optional().describe('Quanto attendere che il ricalcolo PARTA prima di dichiarare no-op (default 5000; misurato ~0,6 s)'),
      verbose: z.boolean().optional().describe('Progress passo-passo in console per il debug (default false: si postano solo run conclusa, zero-trade e stop)'),
      maximize_for_screenshot: z.boolean().optional().describe('Massimizza il pannello Strategy Tester per lo scatto dell\'equity e lo rimette com\'era (default true)'),
      run_ids: z.array(z.number().int()).optional().describe('Esegui QUESTE run per id, nell\'ordine dato (varianti di costo: il ?next=1 le filtra apposta). Senza, esegue le pending della sessione come sempre'),
      strategy_name: z.string().optional().describe('Titolo della strategia sul chart, per risolvere entity_id quando non lo hai'),
      measure_timing: z.boolean().optional().describe('Restituisce la scomposizione del tempo di ogni run (timing). Default false: il ritorno resta quello di sempre'),
    },
    async (args) => {
      try {
        const { base, token } = resolveConfig();
        const api = makeApi({ base, token });
        return jsonResult(await core.grindSession(args, { api }));
      } catch (err) {
        return rispostaErrore(err);
      }
    }
  );

  server.tool(
    'bt_apply',
    'Replica un backtest Pine Algos sul chart: symbol, timeframe, periodo di test, input di logica e Proprietà, per id esatto, con readback. Ritorna cosa ha applicato, gli input non confermati e il confronto fra le metriche del tester e quelle del backtest. Si ferma con un codice (strategy_not_on_chart, version_mismatch, period_not_applied, stale_metrics…) invece di improvvisare.',
    {
      backtest_id: z.number().int().describe('Id del backtest Pine Algos da replicare'),
      command_id: z.number().int().optional().describe('Id del comando operatore, per i progress in console'),
      recalc_timeout_ms: z.number().int().optional().describe('Attesa massima del ricalcolo (default 45000)'),
    },
    async (args) => {
      try {
        const { base, token } = resolveConfig();
        const api = makeApi({ base, token });
        return jsonResult(await applyBacktest(args, { api }));
      } catch (err) {
        return jsonResult({ success: false, error: err.message }, true);
      }
    }
  );

  server.tool(
    'bt_check_version',
    'Dice se la strategia sul grafico ha il codice di una versione Pine Algos, senza aprire l\'editor. Sola lettura: non cambia il grafico e non salva script. ok true = stesso codice; false = un altro codice; null = uno dei due codici non si legge (il perché è in motivo). script_id e tv_version dicono cosa c\'è sul grafico. bt_apply e bt_grind fanno già questo controllo da soli.',
    {
      version_id: z.number().int().describe('Id della versione Pine Algos attesa sul grafico'),
      entity_id: z.string().optional().describe('entity_id della strategia (da chart_get_state). Senza, l\'unica strategia sul grafico'),
    },
    async (args) => {
      try {
        const { base, token } = resolveConfig();
        const api = makeApi({ base, token });
        return jsonResult(await controllaVersione(args, { api }));
      } catch (err) {
        return jsonResult({ success: false, error: err.message }, true);
      }
    }
  );

  server.tool(
    'bt_diagnose',
    'Diagnosi di un backtest Pine Algos, in una chiamata sola: lo riproduce sul chart, controlla che trade e netto coincidano, legge tutti i trade e le candele del periodo, calcola i controlli (vantaggio, entrata, stop, uscita, lati, orari) e deposita le misure sull\'Analisi. Sola lettura del codice: non compila e non salva niente. Ritorna i controlli già calcolati col loro stato (confirmed, possible, not_shown, insufficient): non rifare i conti a mano e non leggere altri periodi. Può durare qualche minuto. Si ferma con un codice (report_mismatch, report_unreadable, version_mismatch, measurements_rejected…) invece di misurare un altro backtest.',
    {
      analysis_id: z.number().int().describe('Id dell\'Analisi di tipo diagnosi che riceve le misure'),
      backtest_id: z.number().int().describe('Id del backtest Pine Algos da diagnosticare'),
      command_id: z.number().int().optional().describe('Id del comando operatore, per i progress in console'),
    },
    async (args) => {
      try {
        const { base, token } = resolveConfig();
        const api = makeApi({ base, token });
        return jsonResult(await diagnostica(args, { api }));
      } catch (err) {
        return jsonResult({ success: false, error: err.message }, true);
      }
    }
  );

  server.tool(
    'bt_measure',
    'Esegue per intero una campagna Pine Algos di SOLA MISURA: mette sul grafico la versione giusta, mercato, timeframe e periodo, riporta gli input ai default del codice, registra le Proprietà lette sul grafico, misura e salva il backtest. Se sul grafico non c\'è nessuna strategia la aggiunge; se ce n\'è un\'altra o più di una si ferma senza toccare niente. Se la misura c\'è già la restituisce senza rifarla. Ritorna ok, backtest_id e metrics, oppure ok false con classe ed error: ambiente = guasto passeggero, la campagna si può riprendere; configurazione = prima va corretto quello che dice error; esito = non riprovare.',
    {
      campaign_id: z.number().int().describe('Id della campagna di sola misura'),
      command_id: z.number().int().optional().describe('Id del comando operatore, per i progress in console'),
    },
    async (args) => {
      try {
        const { base, token } = resolveConfig();
        const api = makeApi({ base, token });
        return jsonResult(await misuraCampagna(args, { api }));
      } catch (err) {
        return rispostaErrore(err);
      }
    }
  );

  server.tool(
    'bt_phase',
    'Esegue le prove di una FASE di una campagna Pine Algos in una chiamata: applica mercato, timeframe, periodo e input, misura, e manda le righe alla piattaforma. Non salva backtest, non fa screenshot. Fase nuova: type e trials; ogni prova porta solo gli input che cambiano rispetto alla configurazione di lavoro della campagna; senza periodo vale il periodo di ricerca; la fase base ha una prova sola, vuota. Rifiuta, prima di eseguirne una, le prove che toccano il periodo riservato o che superano le prove rimaste. Ritorna la tabella calcolata dalla piattaforma, mai le righe. Al massimo 25 prove e 10 minuti per chiamata: se torna remaining_in_phase > 0 senza stopped_reason, oppure pending_file, richiamalo con phase_id. Se torna stopped_reason leggi kind e detail prima di richiamare: se lo stesso fermo si ripete sulla stessa prova non insistere, registra la decisione della fase. Se la chiamata finisce su una prova fallita o a zero trade il grafico torna da solo alla configurazione di lavoro (chart_restored: true; false = non ci è riuscito, il grafico resta sulla prova non riuscita).',
    {
      campaign_id: z.number().int().describe('Id della campagna Pine Algos'),
      phase_id: z.number().int().optional().describe('Id della fase da riprendere; senza, si apre una fase nuova (servono type e trials). Non passarlo insieme a type o trials'),
      type: z.enum(['base', 'entry', 'filter', 'management', 'risk', 'scale', 'hold']).optional().describe('Tipo della fase nuova (scale = Taratura della manopola di scala)'),
      round: z.number().int().min(1).optional().describe('Facoltativo: il giro della fase nuova (1 il primo, 2 il secondo giro); senza, quello in corso'),
      symbol: z.string().optional().describe('Facoltativo: il mercato della campagna (per esempio TVC:NDQ); senza, vale quello della campagna. Deve essere il mercato della campagna'),
      trials: z.array(z.object({
        key: z.string().max(64).optional().describe('Chiave della prova (senza: t1, t2…)'),
        label: z.string().max(120).optional().describe('Etichetta leggibile della prova'),
        period_start: z.string().optional().describe('Inizio periodo YYYY-MM-DD; senza periodo vale il periodo di ricerca'),
        period_end: z.string().optional().describe('Fine periodo YYYY-MM-DD; senza periodo vale il periodo di ricerca'),
        inputs: z.array(z.object({
          name: z.string().describe("Nome dell'input, come nella mappa della campagna"),
          position: z.number().int().optional().describe("Posizione dell'input quando il nome si ripete"),
          value: z.union([z.string(), z.number(), z.boolean()]).describe('Valore da applicare (la stringa vuota e un valore valido)'),
        })).max(10).optional().describe('Solo gli input che cambiano rispetto alla configurazione di lavoro della campagna'),
      })).max(60).optional().describe('Prove della fase nuova (la fase base ne ha una sola, vuota)'),
      entity_id: z.string().optional().describe('entity_id della strategia bersaglio. Opzionale se passi strategy_name'),
      strategy_name: z.string().optional().describe('Titolo della strategia sul chart, per risolvere entity_id'),
      command_id: z.number().int().optional().describe('Id del comando operatore, per i progress in console'),
      max_trials_per_call: z.number().int().optional().describe('Massimo di prove per chiamata (default e massimo 25)'),
      time_budget_ms: z.number().int().optional().describe('Tempo massimo della chiamata in millisecondi (default e massimo 600000, cioè 10 minuti)'),
      recalc_timeout_ms: z.number().int().max(120000).optional().describe('Attesa massima del ricalcolo per prova (default 45000, massimo 120000)'),
    },
    async (args) => {
      try {
        if (args.phase_id != null && (args.type != null || args.trials != null)) {
          return jsonResult({ success: false, error: 'Passa phase_id (per riprendere una fase) oppure type e trials (per aprirne una nuova), non tutti e due: con phase_id le prove passate qui verrebbero ignorate.' }, true);
        }
        if (args.phase_id == null && !(args.type != null && args.trials != null)) {
          return jsonResult({ success: false, error: 'Servono phase_id (per riprendere una fase) oppure type e trials (per aprirne una nuova)' }, true);
        }
        const { base, token } = resolveConfig();
        const api = makeApi({ base, token });
        // Il registro locale e' per piattaforma: la fase 9 del locale non e' la fase 9 della produzione.
        return jsonResult(await eseguiFase(args, { api, registro: creaRegistro({ ambito: base }) }));
      } catch (err) {
        // Le chiamate di avvio (stato della campagna, dichiarazione, lettura della fase) che non
        // arrivano: prima di loro non si e' toccato niente.
        const error = err?.piattaforma_all_avvio
          ? `La piattaforma non risponde: ${err.message}. Nessuna prova è stata eseguita.`
          : err.message;
        return rispostaErrore(err, error);
      }
    }
  );
}
