import 'dotenv/config';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { WebSocketServer, type WebSocket } from 'ws';
import { createServer as createViteServer } from 'vite';
import { UltrasonicJournalDb } from './server/journalDb.ts';
import {
  calculateFuturesLongSizing,
  UltrasonicTradingEngine,
} from './server/marketEngine.ts';
import { DeltaExchangeClient } from './server/deltaClient.ts';
import { askSwarmConsole } from './server/swarmAi.ts';
import type { InstrumentId, RiskConfig, StrategyConfig } from './src/types/trading.ts';

const VALID_INSTRUMENTS: Set<InstrumentId> = new Set([
  'BTCUSD',
  'ETHUSD',
  'SOLUSD',
  'XRPUSD',
  'DOGEUSD',
]);

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '256kb' }));

  const journal = new UltrasonicJournalDb(process.env.SQLITE_DB_PATH);
  await journal.init();

  const delta = new DeltaExchangeClient();
  const engine = new UltrasonicTradingEngine(journal);

  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws/desk' });

  let broadcastScheduled = false;
  const broadcastSnapshot = (immediate = false) => {
    const emitNow = () => {
      broadcastScheduled = false;
      if (wss.clients.size === 0) return;
      const snapshot = engine.getCurrentSnapshot(delta.getStatus());
      const payload = JSON.stringify({ type: 'SNAPSHOT', data: snapshot });
      wss.clients.forEach((client: WebSocket) => {
        if (client.readyState === 1) {
          client.send(payload);
        }
      });
    };

    if (immediate) {
      emitNow();
      return;
    }
    if (!broadcastScheduled) {
      broadcastScheduled = true;
      setTimeout(emitNow, 300);
    }
  };

  // Wire ONLY authentic real-time Delta Exchange REST + WebSocket events into the engine (ZERO simulation)
  delta.attachHandlers({
    onTicker: (ticker) => {
      engine.ingestRealTicker(ticker, delta.getStatus());
      broadcastSnapshot(false);
    },
    onOrderBook: (book) => {
      engine.ingestRealOrderBook(book);
      broadcastSnapshot(false);
    },
    onCandles: (symbol, tf, candles) => {
      engine.ingestRealCandles(symbol, tf, candles);
      broadcastSnapshot(false);
    },
    onStatusChange: (_status, logMessage) => {
      if (logMessage) {
        engine.logTelemetry('Scout', delta.getStatus().connected ? 'INFO' : 'WARN', logMessage);
      }
      broadcastSnapshot(true);
    },
  });

  // Only auto-connect real Delta Exchange feed at boot if API credentials exist in server env.
  // Otherwise stay cleanly DISCONNECTED (market completely static until user connects).
  if (delta.hasEnvCredentials()) {
    void delta.connectRealFeed();
  } else {
    engine.logTelemetry(
      'Scout',
      'INFO',
      'Desk initialized in ZERO-SIMULATION mode (Futures BUY-ONLY). Connect Delta Exchange to stream live Perpetual Futures.',
    );
  }

  wss.on('connection', (ws: WebSocket) => {
    const snap = engine.getCurrentSnapshot(delta.getStatus());
    ws.send(JSON.stringify({ type: 'SNAPSHOT', data: snap }));
  });

  // Health Check
  app.get('/api/health', (_req, res) => {
    res.status(200).json({
      status: 'ok',
      desk: 'Synthetic Edge Pro — Delta Exchange Perpetual Futures BUY-ONLY Desk (Zero Simulation)',
      delta: delta.getStatus(),
      timestamp: new Date().toISOString(),
    });
  });

  // Full live desk snapshot
  app.get('/api/snapshot', (_req, res) => {
    res.json(engine.getCurrentSnapshot(delta.getStatus()));
  });

  // Explicitly connect REAL Delta Exchange Perpetual Futures REST + WebSocket feed
  app.post('/api/delta/connect', async (_req, res) => {
    const result = await delta.connectRealFeed();
    const snap = engine.getCurrentSnapshot(delta.getStatus());
    broadcastSnapshot(true);
    res.status(result.ok ? 200 : 502).json({
      ok: result.ok,
      message: result.message,
      error: result.ok ? undefined : result.message,
      snapshot: snap,
    });
  });

  // Explicitly disconnect Delta Exchange live feed (freezes market immediately)
  app.post('/api/delta/disconnect', (_req, res) => {
    const result = delta.disconnectFeed();
    const snap = engine.getCurrentSnapshot(delta.getStatus());
    broadcastSnapshot(true);
    res.json({
      ok: result.ok,
      message: result.message,
      snapshot: snap,
    });
  });

  // Switch active crypto USD Perpetual Futures pair
  app.post('/api/instrument', (req, res) => {
    const raw = String(req.body?.instrumentId ?? '').toUpperCase() as InstrumentId;
    if (!VALID_INSTRUMENTS.has(raw)) {
      res.status(400).json({
        error: 'Invalid instrumentId (expected BTCUSD, ETHUSD, SOLUSD, XRPUSD, or DOGEUSD)',
      });
      return;
    }
    engine.setActiveInstrument(raw);
    const snap = engine.getCurrentSnapshot(delta.getStatus());
    broadcastSnapshot(true);
    res.json(snap);
  });

  // Perpetual Futures BUY (LONG) Executioner — Options (CE/PE) and Shorting strictly forbidden
  app.post('/api/trade/execute', async (req, res) => {
    const rawInst = String(req.body?.instrumentId ?? engine.getActiveInstrument()).toUpperCase() as InstrumentId;
    const rawSide = String(req.body?.side ?? 'LONG').toUpperCase();

    if (!VALID_INSTRUMENTS.has(rawInst)) {
      res.status(400).json({ error: 'Invalid Perpetual Futures instrumentId.' });
      return;
    }

    if (rawSide !== 'LONG' && rawSide !== 'BUY') {
      res.status(400).json({
        error: 'Delta Exchange Futures-Only Desk: Only Perpetual Futures BUY (LONG) orders are allowed. Options (CE/PE) and Shorting are disabled.',
      });
      return;
    }

    const deltaStatus = delta.getStatus();
    const snapBefore = engine.getCurrentSnapshot(deltaStatus);
    const inst = snapBefore.instruments[rawInst];

    if (!deltaStatus.connected || !inst?.hasLiveData || inst.markPrice <= 0) {
      res.status(400).json({
        error: 'Delta Exchange real market feed is not connected. Connect live Delta feed before executing Futures BUY orders.',
        snapshot: snapBefore,
      });
      return;
    }

    if (!snapBefore.evaluation.guardianCheck.allowed) {
      res.status(403).json({
        error: `Guardian AEGIS Veto: ${snapBefore.evaluation.guardianCheck.reason}`,
        snapshot: snapBefore,
      });
      return;
    }

    const strategy = journal.getStrategyConfig();
    const riskState = journal.getRiskState();
    const requestedLeverage =
      typeof req.body?.leverage === 'number' && Number.isFinite(req.body.leverage)
        ? Math.min(25, Math.max(1, Math.floor(req.body.leverage)))
        : strategy.leverage;

    const availableCap = engine.getAvailableCapital(riskState);
    const sizing = calculateFuturesLongSizing(
      inst,
      availableCap,
      requestedLeverage,
      strategy.marginAllocPct,
    );

    if (!sizing.affordable || sizing.contracts < 1) {
      res.status(400).json({
        error: `Capital Limit: ${sizing.reason}. Close an open position or increase leverage.`,
        snapshot: snapBefore,
      });
      return;
    }

    let routeNote = `Delta Perp Manual BUY (${sizing.leverage}x)`;
    if (strategy.executionMode === 'LIVE') {
      const liveRes = await delta.placeLiveFuturesBuy({
        symbol: rawInst,
        size: sizing.contracts,
      });
      if (!liveRes.ok) {
        engine.logTelemetry('Executioner', 'VETO', liveRes.note);
        res.status(502).json({
          error: liveRes.note,
          snapshot: engine.getCurrentSnapshot(delta.getStatus()),
        });
        return;
      }
      routeNote = liveRes.note;
    }

    const pos = engine.executeLongFuturesOrder(
      rawInst,
      strategy,
      riskState,
      snapBefore.evaluation.convictionScore,
      routeNote,
      sizing.leverage,
    );
    const snap = engine.getCurrentSnapshot(delta.getStatus());
    broadcastSnapshot(true);
    res.json({ ok: Boolean(pos), position: pos, snapshot: snap });
  });

  // Close open LONG Perpetual Futures position (reduce-only in LIVE mode)
  app.post('/api/trade/close', async (req, res) => {
    const positionId = String(req.body?.positionId ?? '').trim();
    if (!positionId) {
      res.status(400).json({ error: 'positionId is required' });
      return;
    }

    const snapBefore = engine.getCurrentSnapshot(delta.getStatus());
    const openPos = snapBefore.positions.find((p) => p.id === positionId);
    if (!openPos) {
      res.status(404).json({ error: 'Open position not found' });
      return;
    }

    if (openPos.mode === 'LIVE') {
      const liveClose = await delta.closeLiveLongPosition(openPos.instrumentId, openPos.qty);
      if (!liveClose.ok) {
        res.status(502).json({ error: liveClose.note, snapshot: snapBefore });
        return;
      }
    }

    const trade = engine.closePosition(
      positionId,
      'MANUAL',
      journal.getRiskConfig(),
      journal.getRiskState(),
    );
    const snap = engine.getCurrentSnapshot(delta.getStatus());
    broadcastSnapshot(true);
    res.json({ ok: Boolean(trade), trade, snapshot: snap });
  });

  // Update Delta Exchange Auth, Strategy, or Risk/AEGIS settings
  app.post('/api/settings', async (req, res) => {
    let deltaMessage = '';
    if (req.body?.delta && typeof req.body.delta === 'object') {
      const result = await delta.configureCredentials({
        baseUrl: typeof req.body.delta.baseUrl === 'string' ? req.body.delta.baseUrl : undefined,
        wsUrl: typeof req.body.delta.wsUrl === 'string' ? req.body.delta.wsUrl : undefined,
        apiKey: typeof req.body.delta.apiKey === 'string' ? req.body.delta.apiKey : undefined,
        apiSecret: typeof req.body.delta.apiSecret === 'string' ? req.body.delta.apiSecret : undefined,
        accountLabel: typeof req.body.delta.accountLabel === 'string' ? req.body.delta.accountLabel : undefined,
      });
      if (!result.ok) {
        res.status(400).json({ error: result.message, snapshot: engine.getCurrentSnapshot(delta.getStatus()) });
        return;
      }
      deltaMessage = result.message;
    }

    if (req.body?.strategy && typeof req.body.strategy === 'object') {
      const cur = journal.getStrategyConfig();
      const s = req.body.strategy as Partial<StrategyConfig>;
      const next: StrategyConfig = {
        executionMode: s.executionMode === 'LIVE' ? 'LIVE' : s.executionMode === 'PAPER' ? 'PAPER' : cur.executionMode,
        autoExecute: typeof s.autoExecute === 'boolean' ? s.autoExecute : cur.autoExecute,
        minConvictionScore: typeof s.minConvictionScore === 'number' ? Math.min(9.5, Math.max(4, s.minConvictionScore)) : cur.minConvictionScore,
        leverage: typeof s.leverage === 'number' ? Math.min(25, Math.max(1, Math.floor(s.leverage))) : cur.leverage,
        marginAllocPct: typeof s.marginAllocPct === 'number' ? Math.min(95, Math.max(20, Math.floor(s.marginAllocPct))) : cur.marginAllocPct,
        fixedSlPct: typeof s.fixedSlPct === 'number' ? Math.min(40, Math.max(3, s.fixedSlPct)) : cur.fixedSlPct,
        trailingSlPct: typeof s.trailingSlPct === 'number' ? Math.min(30, Math.max(2, s.trailingSlPct)) : cur.trailingSlPct,
        catastropheSlPct: typeof s.catastropheSlPct === 'number' ? Math.min(60, Math.max(10, s.catastropheSlPct)) : cur.catastropheSlPct,
        wickProtectionSec: typeof s.wickProtectionSec === 'number' ? Math.min(120, Math.max(0, s.wickProtectionSec)) : cur.wickProtectionSec,
        minScalpHoldSec: typeof s.minScalpHoldSec === 'number' ? Math.min(600, Math.max(0, s.minScalpHoldSec)) : cur.minScalpHoldSec,
        targetPct: typeof s.targetPct === 'number' ? Math.min(100, Math.max(5, s.targetPct)) : cur.targetPct,
        blockDeadCatBounce: typeof s.blockDeadCatBounce === 'boolean' ? s.blockDeadCatBounce : cur.blockDeadCatBounce,
      };
      journal.saveStrategyConfig(next);
    }

    if (req.body?.risk && typeof req.body.risk === 'object') {
      const cur = journal.getRiskConfig();
      const r = req.body.risk as Partial<RiskConfig>;
      const next: RiskConfig = {
        startingCapital: typeof r.startingCapital === 'number' ? Math.max(500, r.startingCapital) : cur.startingCapital,
        dailyLossLimitInr: typeof r.dailyLossLimitInr === 'number' ? Math.max(100, r.dailyLossLimitInr) : cur.dailyLossLimitInr,
        maxTradesPerDay: typeof r.maxTradesPerDay === 'number' ? Math.min(50, Math.max(1, Math.floor(r.maxTradesPerDay))) : cur.maxTradesPerDay,
        maxConsecutiveLosses: typeof r.maxConsecutiveLosses === 'number' ? Math.min(10, Math.max(1, Math.floor(r.maxConsecutiveLosses))) : cur.maxConsecutiveLosses,
        cooldownAfterLossSec: typeof r.cooldownAfterLossSec === 'number' ? Math.min(1800, Math.max(0, Math.floor(r.cooldownAfterLossSec))) : cur.cooldownAfterLossSec,
        killSwitch: typeof r.killSwitch === 'boolean' ? r.killSwitch : cur.killSwitch,
      };
      journal.saveRiskConfig(next);
      if (next.startingCapital !== cur.startingCapital) {
        const rs = journal.getRiskState();
        rs.carryForwardCapital = next.startingCapital + journal.getTotalRealizedPnl();
        journal.saveRiskState(rs);
      }
    }

    engine.logTelemetry(
      'Chronicler',
      'INFO',
      deltaMessage || 'Delta Futures Strategy & AEGIS Risk settings persisted to SQLite.',
    );
    const snap = engine.getCurrentSnapshot(delta.getStatus());
    broadcastSnapshot(true);
    res.json({ ok: true, message: deltaMessage || 'Settings saved', snapshot: snap });
  });

  // Guardian Reset Streak
  app.post('/api/guardian/reset-streak', (_req, res) => {
    engine.resetGuardianStreak();
    const snap = engine.getCurrentSnapshot(delta.getStatus());
    broadcastSnapshot(true);
    res.json({ ok: true, snapshot: snap });
  });

  // Guardian Kill Switch toggle
  app.post('/api/guardian/kill-switch', (req, res) => {
    const risk = journal.getRiskConfig();
    risk.killSwitch = typeof req.body?.enabled === 'boolean' ? req.body.enabled : !risk.killSwitch;
    journal.saveRiskConfig(risk);
    engine.logTelemetry(
      'Guardian',
      risk.killSwitch ? 'VETO' : 'INFO',
      risk.killSwitch
        ? 'AEGIS KILL SWITCH ENGAGED — All Futures entries blocked.'
        : 'AEGIS Kill Switch released.',
    );
    const snap = engine.getCurrentSnapshot(delta.getStatus());
    broadcastSnapshot(true);
    res.json({ ok: true, killSwitch: risk.killSwitch, snapshot: snap });
  });

  // A/B/C/D Real Historical Candles Backtester
  app.post('/api/backtest', (req, res) => {
    const raw = String(req.body?.instrumentId ?? engine.getActiveInstrument()).toUpperCase() as InstrumentId;
    const instId = VALID_INSTRUMENTS.has(raw) ? raw : engine.getActiveInstrument();
    const variants = engine.runBacktestABCD(instId);
    if (variants.length > 0) {
      engine.logTelemetry(
        'Chronicler',
        'INFO',
        `Ran Real-Candle A/B/C/D Futures Long Backtest on ${instId}: Profile D Sharpe ${variants[3].sharpe}`,
      );
    }
    res.json({
      ok: true,
      instrumentId: instId,
      variants,
      requiresConnection: variants.length === 0,
    });
  });

  // Swarm Console Q&A
  app.post('/api/swarm/ask', async (req, res) => {
    const prompt = String(req.body?.prompt ?? '').trim();
    if (!prompt) {
      res.status(400).json({ error: 'Prompt is required' });
      return;
    }
    const snap = engine.getCurrentSnapshot(delta.getStatus());
    const reply = await askSwarmConsole(prompt, snap);
    engine.logTelemetry(reply.agent, 'INFO', `Swarm Q: "${prompt.slice(0, 48)}"`);
    res.json(reply);
  });

  // Test Toast + Chime trigger
  app.post('/api/toast/test', (_req, res) => {
    const alert = engine.triggerTestAlert();
    const snap = engine.getCurrentSnapshot(delta.getStatus());
    broadcastSnapshot(true);
    res.json({ ok: true, alert, snapshot: snap });
  });

  if (process.env.NODE_ENV === 'production') {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const port = Number(process.env.PORT || 3000);
  server.listen(port, '0.0.0.0', () => {
    console.log(
      `Synthetic Edge Pro — Delta Exchange Futures BUY-ONLY Desk (Zero Simulation) listening on http://0.0.0.0:${port}`,
    );
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
