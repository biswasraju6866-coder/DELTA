import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {
  calculateFuturesLongSizing,
  evaluate_seven_agents,
  UltrasonicTradingEngine,
} from './marketEngine.ts';
import { UltrasonicJournalDb } from './journalDb.ts';
import { validateDeltaUrl, type DeltaRealTicker } from './deltaClient.ts';
import type { DeltaStatus, SmcCandle } from '../src/types/trading.ts';

function makeDeltaStatus(connected: boolean): DeltaStatus {
  return {
    connected,
    apiOnline: connected,
    authenticated: false,
    feedMode: connected ? 'DELTA_WS_LIVE' : 'DISCONNECTED',
    feedHealthPct: connected ? 100 : 0,
    wsLatencyMs: connected ? 14 : 0,
    baseUrl: 'https://api.india.delta.exchange',
    wsUrl: 'wss://socket.india.delta.exchange',
    accountLabel: 'Delta Test Desk',
    lastError: null,
    lastTickAt: connected ? new Date().toISOString() : null,
  };
}

function resetTestDb(filePath: string) {
  if (fs.existsSync(filePath)) {
    fs.unlinkSync(filePath);
  }
}

function makeBullishCandles(base: number): SmcCandle[] {
  return Array.from({ length: 10 }, (_, i) => {
    const open = base + i * 25;
    const close = open + 22;
    return {
      time: `10:${String(i * 3).padStart(2, '0')}`,
      open,
      high: close + 6,
      low: open - 4,
      close,
      volume: 1000 + i * 50,
      tag: i === 9 ? 'BOS' : null,
    };
  });
}

function makeRealBtcTicker(markPrice = 44200): DeltaRealTicker {
  return {
    symbol: 'BTCUSD',
    markPrice,
    spotPrice: markPrice - 10,
    open: markPrice - 250,
    high24h: markPrice + 120,
    low24h: markPrice - 400,
    changePct24h: 0.57,
    fundingRatePct: 0.008,
    openInterestUsd: 32_400_000,
    openInterestContracts: 733,
    contractValue: 0.001,
    tickSize: 0.5,
    bestBid: markPrice - 0.5,
    bestAsk: markPrice + 0.5,
    bidSize: 4500,
    askSize: 1200,
    timestampMs: Date.now(),
  };
}

test('Zero Simulation: Disconnected engine has zero prices, zero fake trades, zero open positions, and stays OFFLINE', async () => {
  const dbPath = './data/test_delta_offline.sqlite';
  resetTestDb(dbPath);
  const db = new UltrasonicJournalDb(dbPath);
  await db.init();
  const engine = new UltrasonicTradingEngine(db);

  const snap = engine.getCurrentSnapshot(makeDeltaStatus(false));
  assert.equal(snap.delta.connected, false);
  assert.equal(snap.instruments.BTCUSD.hasLiveData, false);
  assert.equal(snap.instruments.BTCUSD.markPrice, 0);
  assert.equal(snap.instruments.BTCUSD.smc.candles3m.length, 0);
  assert.equal(snap.positions.length, 0);
  assert.equal(snap.recentTrades.length, 0);
  assert.equal(snap.capital.startingCapital, 3000);
  assert.equal(snap.capital.availableCapital, 3000);
  assert.equal(snap.serviceCharges.dailyTotalChargesInr, 0);
  assert.equal(snap.evaluation.coreState, 'OFFLINE');
  assert.equal(snap.evaluation.action, 'HOLD');
  assert.equal(snap.evaluation.guardianCheck.allowed, false);

  // Attempting to execute while disconnected must return null
  const blocked = engine.executeLongFuturesOrder('BTCUSD', snap.strategy, db.getRiskState(), 8.5);
  assert.equal(blocked, null);

  // Backtester must not fabricate results when disconnected
  assert.deepEqual(engine.runBacktestABCD('BTCUSD'), []);
});

test('validateDeltaUrl blocks SSRF private/loopback targets and allows official Delta Exchange hosts', () => {
  assert.equal(
    validateDeltaUrl('https://api.india.delta.exchange', 'https:'),
    'https://api.india.delta.exchange',
  );
  assert.equal(
    validateDeltaUrl('wss://socket.india.delta.exchange', 'wss:'),
    'wss://socket.india.delta.exchange',
  );
  assert.throws(() => validateDeltaUrl('https://127.0.0.1/v2', 'https:'));
  assert.throws(() => validateDeltaUrl('https://169.254.169.254/latest', 'https:'));
  assert.throws(() => validateDeltaUrl('http://api.india.delta.exchange', 'https:'));
});

test('Perpetual Futures BUY-ONLY sizing fits strictly inside ₹3,000 capital (including ₹30 charges)', () => {
  const sizing = calculateFuturesLongSizing(
    { hasLiveData: true, markPrice: 44200, contractValue: 0.001, priceDecimals: 1 },
    3000,
    10,
    80,
  );
  assert.equal(sizing.affordable, true);
  assert.ok(sizing.contracts >= 1);
  assert.ok(sizing.marginInr + 30 <= 3000);
  assert.ok(sizing.liqPrice < 44200);
});

test('Real Delta ticker ingestion updates mark price, executes LONG Futures ONLY, and deducts exact ₹30 charges', async () => {
  const dbPath = './data/test_delta_live_exec.sqlite';
  resetTestDb(dbPath);
  const db = new UltrasonicJournalDb(dbPath);
  await db.init();
  const engine = new UltrasonicTradingEngine(db);
  const liveStatus = makeDeltaStatus(true);

  engine.ingestRealCandles('BTCUSD', '3m', makeBullishCandles(43960));
  engine.ingestRealCandles('BTCUSD', '15m', makeBullishCandles(43800));
  engine.ingestRealTicker(makeRealBtcTicker(44200), liveStatus);

  const snap = engine.getCurrentSnapshot(liveStatus);
  assert.equal(snap.instruments.BTCUSD.hasLiveData, true);
  assert.equal(snap.instruments.BTCUSD.markPrice, 44200);
  assert.equal(snap.evaluation.agents.length, 7);

  // Execute LONG Futures order on real BTCUSD price
  const strategy = db.getStrategyConfig();
  const risk = db.getRiskConfig();
  const pos = engine.executeLongFuturesOrder('BTCUSD', strategy, db.getRiskState(), 8.4, 'Test Futures BUY');
  assert.ok(pos);
  assert.equal(pos.side, 'LONG');
  assert.equal(pos.symbol, 'BTCUSD PERP');
  assert.equal(pos.estCharges, 30);
  assert.equal(pos.unrealizedPnl, -30);
  assert.ok(pos.deployedInr + 30 <= 3000);

  // Real ticker moves up +$200 -> LONG position unrealized P&L rises accurately
  engine.ingestRealTicker(makeRealBtcTicker(44400), liveStatus);
  const afterTick = engine.getCurrentSnapshot(liveStatus);
  assert.ok(afterTick.positions[0].grossUnrealizedPnl > 0);

  // Close LONG position -> exact ₹30 round-trip charge recorded & Daily Service Charge Calculator synced
  const closed = engine.closePosition(pos.id, 'MANUAL', risk, db.getRiskState());
  assert.ok(closed);
  assert.equal(closed.side, 'LONG');
  assert.equal(closed.charges, 30);
  assert.equal(closed.pnl, closed.grossPnl - 30);

  const afterClose = engine.getCurrentSnapshot(liveStatus);
  assert.equal(afterClose.serviceCharges.todayClosedTrades, 1);
  assert.equal(afterClose.serviceCharges.dailyTotalChargesInr, 30);
  assert.equal(
    afterClose.serviceCharges.buyBrokerageInr +
      afterClose.serviceCharges.sellBrokerageInr +
      afterClose.serviceCharges.taxesInr,
    30,
  );
});

test('evaluate_seven_agents honors Dead-Cat Bounce VETO, AEGIS Kill Switch, and stays flat in bearish downtrend (never shorts)', async () => {
  const dbPath = './data/test_delta_veto.sqlite';
  resetTestDb(dbPath);
  const db = new UltrasonicJournalDb(dbPath);
  await db.init();
  const engine = new UltrasonicTradingEngine(db);
  const liveStatus = makeDeltaStatus(true);

  engine.ingestRealCandles('BTCUSD', '3m', makeBullishCandles(43960));
  engine.ingestRealTicker(makeRealBtcTicker(44200), liveStatus);
  const snap = engine.getCurrentSnapshot(liveStatus);

  // Dead-cat bounce trap triggers VETO
  const trapInst = structuredClone(snap.instruments.BTCUSD);
  trapInst.smc.deadCatBounceTrap = true;
  const trapEval = evaluate_seven_agents(
    trapInst,
    snap.strategy,
    snap.risk,
    db.getRiskState(),
    0,
    [],
    liveStatus,
  );
  assert.equal(trapEval.coreState, 'VETO');
  assert.equal(trapEval.action, 'VETO');

  // Bearish downtrend MUST NOT trigger any trade (LONG-ONLY policy -> HOLD)
  const bearInst = structuredClone(snap.instruments.BTCUSD);
  bearInst.regime.type = 'TRENDING_DOWN';
  bearInst.smc.tf3mStructure = 'LH/LL Bearish';
  const bearEval = evaluate_seven_agents(
    bearInst,
    snap.strategy,
    snap.risk,
    db.getRiskState(),
    0,
    [],
    liveStatus,
  );
  assert.equal(bearEval.action, 'HOLD');
  assert.equal(bearEval.coreState, 'SCANNING');

  // AEGIS Kill Switch triggers VETO
  const killEval = evaluate_seven_agents(
    snap.instruments.BTCUSD,
    snap.strategy,
    { ...snap.risk, killSwitch: true },
    db.getRiskState(),
    0,
    [],
    liveStatus,
  );
  assert.equal(killEval.coreState, 'VETO');
  assert.equal(killEval.guardianCheck.allowed, false);
});
