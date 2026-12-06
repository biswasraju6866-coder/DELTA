import type {
  AgentEvaluation,
  AlertEvent,
  BacktestVariant,
  CoreState,
  DeltaStatus,
  DeskSnapshot,
  FuturesSetupPick,
  GuardianCheck,
  InstrumentId,
  InstrumentSnapshot,
  MarketRegimeType,
  MarketScanItem,
  OrderBookLevel,
  PositionRecord,
  RiskConfig,
  SevenAgentResult,
  SmcCandle,
  StrategyConfig,
  TelemetryEvent,
  TradeRecord,
} from '../src/types/trading.ts';
import type { DeltaRealOrderBook, DeltaRealTicker } from './deltaClient.ts';
import type { PersistedRiskState, UltrasonicJournalDb } from './journalDb.ts';

// Institutional Execution Fee Schedule: ₹10 Buy + ₹10 Sell + ₹10 Tax = ₹30 per round-trip trade
export const BUY_BROKERAGE_INR = 10;
export const SELL_BROKERAGE_INR = 10;
export const TAX_CHARGES_INR = 10;
export const ROUND_TRIP_CHARGES_INR =
  BUY_BROKERAGE_INR + SELL_BROKERAGE_INR + TAX_CHARGES_INR;

// Delta Exchange India INR settlement conversion rate
export const USD_INR_RATE = 85;

interface PerpSpec {
  id: InstrumentId;
  name: string;
  exchange: 'DELTA';
  contractType: 'PERP';
  sessionWindow: string;
  defaultContractValue: number;
  defaultTickSize: number;
  priceDecimals: number;
}

const PERP_SPECS: PerpSpec[] = [
  {
    id: 'BTCUSD',
    name: 'BTC / USD PERP',
    exchange: 'DELTA',
    contractType: 'PERP',
    sessionWindow: '24×7 Perp',
    defaultContractValue: 0.001,
    defaultTickSize: 0.5,
    priceDecimals: 1,
  },
  {
    id: 'ETHUSD',
    name: 'ETH / USD PERP',
    exchange: 'DELTA',
    contractType: 'PERP',
    sessionWindow: '24×7 Perp',
    defaultContractValue: 0.01,
    defaultTickSize: 0.05,
    priceDecimals: 2,
  },
  {
    id: 'SOLUSD',
    name: 'SOL / USD PERP',
    exchange: 'DELTA',
    contractType: 'PERP',
    sessionWindow: '24×7 Perp',
    defaultContractValue: 1.0,
    defaultTickSize: 0.01,
    priceDecimals: 2,
  },
  {
    id: 'XRPUSD',
    name: 'XRP / USD PERP',
    exchange: 'DELTA',
    contractType: 'PERP',
    sessionWindow: '24×7 Perp',
    defaultContractValue: 1.0,
    defaultTickSize: 0.0001,
    priceDecimals: 4,
  },
  {
    id: 'DOGEUSD',
    name: 'DOGE / USD PERP',
    exchange: 'DELTA',
    contractType: 'PERP',
    sessionWindow: '24×7 Perp',
    defaultContractValue: 100.0,
    defaultTickSize: 0.00001,
    priceDecimals: 5,
  },
];

interface RealTickPoint {
  price: number;
  ts: number;
}

interface InternalPerpState {
  spec: PerpSpec;
  hasLiveData: boolean;
  lastTickAt: string | null;
  markPrice: number;
  spotPrice: number;
  open: number;
  high24h: number;
  low24h: number;
  changePct24h: number;
  fundingRatePct: number;
  openInterestUsd: number;
  openInterestContracts: number;
  prevOpenInterestUsd: number;
  contractValue: number;
  tickSize: number;
  bestBid: number;
  bestAsk: number;
  bidSize: number;
  askSize: number;
  bids: OrderBookLevel[];
  asks: OrderBookLevel[];
  tickHistory: RealTickPoint[];
  candles3m: SmcCandle[];
  candles15m: SmcCandle[];
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function roundDec(n: number, dec: number): number {
  const factor = 10 ** dec;
  return Math.round(n * factor) / factor;
}

export function fmtUsd(n: number, dec: number): string {
  if (!Number.isFinite(n) || n <= 0) return '--';
  return `$${n.toLocaleString('en-US', {
    minimumFractionDigits: dec,
    maximumFractionDigits: dec,
  })}`;
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

function nowIstTime(): string {
  return new Date().toLocaleTimeString('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function getIstDayWindowUtc(): { istDate: string; startIsoUtc: string; endIsoUtc: string } {
  const istOffsetMs = 5.5 * 60 * 60 * 1000;
  const istNow = new Date(Date.now() + istOffsetMs);
  const yyyy = istNow.getUTCFullYear();
  const mm = String(istNow.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(istNow.getUTCDate()).padStart(2, '0');
  const istDate = `${yyyy}-${mm}-${dd}`;
  const startUtcMs = Date.UTC(yyyy, istNow.getUTCMonth(), istNow.getUTCDate()) - istOffsetMs;
  const endUtcMs = startUtcMs + 24 * 60 * 60 * 1000;
  return {
    istDate,
    startIsoUtc: new Date(startUtcMs).toISOString(),
    endIsoUtc: new Date(endUtcMs).toISOString(),
  };
}

export interface FuturesLongSizing {
  contracts: number;
  leverage: number;
  notionalUsd: number;
  marginInr: number;
  liqPrice: number;
  affordable: boolean;
  reason: string;
}

/**
 * Pure Delta Exchange Perpetual Futures LONG sizing calculator.
 * Computes exact integer contract count whose isolated margin + ₹30 charges fits strictly inside availableCapitalInr.
 */
export function calculateFuturesLongSizing(
  inst: Pick<InstrumentSnapshot, 'markPrice' | 'contractValue' | 'priceDecimals' | 'hasLiveData'>,
  availableCapitalInr: number,
  leverage: number,
  marginAllocPct = 80,
): FuturesLongSizing {
  const safeLev = clamp(leverage, 1, 25);
  if (!inst.hasLiveData || inst.markPrice <= 0 || inst.contractValue <= 0) {
    return {
      contracts: 0,
      leverage: safeLev,
      notionalUsd: 0,
      marginInr: 0,
      liqPrice: 0,
      affordable: false,
      reason: 'Awaiting live Delta Exchange mark price',
    };
  }

  const maxUsableMarginInr = Math.max(0, availableCapitalInr - ROUND_TRIP_CHARGES_INR);
  const notionalPerContractUsd = inst.markPrice * inst.contractValue;
  const marginPerContractInr = (notionalPerContractUsd / safeLev) * USD_INR_RATE;

  if (marginPerContractInr <= 0 || maxUsableMarginInr < marginPerContractInr) {
    return {
      contracts: 0,
      leverage: safeLev,
      notionalUsd: round2(notionalPerContractUsd),
      marginInr: round2(marginPerContractInr),
      liqPrice: roundDec(inst.markPrice * (1 - 0.9 / safeLev), inst.priceDecimals),
      affordable: false,
      reason: `Min 1 contract margin ₹${Math.round(marginPerContractInr)} + ₹30 exceeds free ₹${Math.round(availableCapitalInr)}`,
    };
  }

  const targetBudgetInr = maxUsableMarginInr * clamp(marginAllocPct / 100, 0.2, 0.98);
  let contracts = Math.floor(targetBudgetInr / marginPerContractInr);
  if (contracts < 1) contracts = 1;

  // Enforce strict hard ceiling so deployed margin + ₹30 never exceeds availableCapitalInr
  while (contracts > 1 && contracts * marginPerContractInr + ROUND_TRIP_CHARGES_INR > availableCapitalInr) {
    contracts -= 1;
  }

  const notionalUsd = round2(contracts * notionalPerContractUsd);
  const marginInr = round2(contracts * marginPerContractInr);
  const liqPrice = roundDec(inst.markPrice * (1 - 0.9 / safeLev), inst.priceDecimals);

  return {
    contracts,
    leverage: safeLev,
    notionalUsd,
    marginInr,
    liqPrice,
    affordable: marginInr + ROUND_TRIP_CHARGES_INR <= availableCapitalInr + 0.01,
    reason: `${contracts} cts @ ${safeLev}x (₹${Math.round(marginInr)} margin)`,
  };
}

/**
 * Pure 7-Agent UltrasonicOS evaluation strictly for Delta Exchange Perpetual Futures BUY-ONLY (LONG ONLY).
 * Zero simulation, zero options, zero shorting.
 */
export function evaluate_seven_agents(
  inst: InstrumentSnapshot,
  strategy: StrategyConfig,
  risk: RiskConfig,
  riskState: PersistedRiskState,
  realizedPnlToday: number,
  openPositions: PositionRecord[],
  deltaStatus: DeltaStatus,
  allInstruments?: Record<InstrumentId, InstrumentSnapshot>,
): SevenAgentResult {
  const nowMs = Date.now();
  const timestamp = nowIstTime();
  const dec = inst.priceDecimals;

  const dailyLossInr = Math.max(0, -realizedPnlToday);
  const dailyLossUsedPct = clamp((dailyLossInr / Math.max(1, risk.dailyLossLimitInr)) * 100, 0, 100);
  const cooldownRemainingSec = Math.max(0, Math.ceil((riskState.cooldownUntilMs - nowMs) / 1000));
  const deployedCap = openPositions.reduce((acc, p) => acc + p.deployedInr, 0);
  const availableCap = Math.max(0, riskState.carryForwardCapital - deployedCap);

  // If Delta Exchange feed is disconnected or this pair has no real tick yet -> strictly OFFLINE / HOLD
  if (!deltaStatus.connected || !inst.hasLiveData || inst.markPrice <= 0) {
    const guardianCheck: GuardianCheck = {
      allowed: false,
      killSwitch: risk.killSwitch,
      dailyLossUsedPct: round2(dailyLossUsedPct),
      dailyLossLimitInr: risk.dailyLossLimitInr,
      tradesToday: riskState.tradesToday,
      maxTradesPerDay: risk.maxTradesPerDay,
      consecutiveLosses: riskState.consecutiveLosses,
      maxConsecutiveLosses: risk.maxConsecutiveLosses,
      cooldownRemainingSec,
      reason: 'Awaiting live Delta Exchange Perpetual Futures connection (no simulated data).',
    };

    const offlineAgents: AgentEvaluation[] = [
      { id: 'scout', name: 'Scout', role: 'Delta Perp Feed', status: 'OFFLINE', confidencePct: 0, summary: 'No real Delta Exchange market feed connected. Prices frozen.', metricLabel: 'Feed', metricValue: 'OFFLINE' },
      { id: 'cartographer', name: 'Cartographer', role: 'SMC & Liq Map', status: 'OFFLINE', confidencePct: 0, summary: 'Awaiting real 3m/15m Delta Perpetual OHLC candles.', metricLabel: 'SMC', metricValue: 'NO DATA' },
      { id: 'hunter', name: 'Hunter', role: 'L2 Orderbook Flow', status: 'OFFLINE', confidencePct: 0, summary: 'Awaiting real Delta L2 orderbook bids/asks.', metricLabel: 'Book', metricValue: '--' },
      { id: 'analyst', name: 'Analyst', role: 'Long-Only Confluence', status: 'OFFLINE', confidencePct: 0, summary: 'Futures BUY-ONLY scanner paused until live Delta feed connects.', metricLabel: 'Score', metricValue: '0.0/10' },
      { id: 'guardian', name: 'Guardian', role: 'AEGIS Risk & Budget', status: 'CAUTION', confidencePct: 100, summary: `₹${Math.round(availableCap).toLocaleString('en-IN')} capital protected. Execution locked while disconnected.`, metricLabel: 'Free Cap', metricValue: `₹${Math.round(availableCap)}` },
      { id: 'executioner', name: 'Executioner', role: 'Futures Buy Router', status: 'OFFLINE', confidencePct: 0, summary: 'Delta Perpetual Futures BUY-ONLY router standing by.', metricLabel: 'Mode', metricValue: 'LOCKED' },
      { id: 'chronicler', name: 'Chronicler', role: 'SQLite Journal', status: 'NOMINAL', confidencePct: 100, summary: 'SQLite journal ready. Zero simulated trades.', metricLabel: 'Journal', metricValue: 'SQLite OK' },
    ];

    return {
      timestamp,
      instrumentId: inst.id,
      coreState: 'OFFLINE',
      action: 'HOLD',
      convictionScore: 0,
      convictionPct: 0,
      whyThisTrade:
        'Delta Exchange real market feed is not connected. Simulation is completely disabled — connect Delta Exchange to receive live Perpetual Futures prices, candles, and orderbook depth (Futures BUY-ONLY).',
      invalidationConditions: [
        'Connect live Delta Exchange API / WebSocket feed to enable real-time Futures scanning',
        'Strictly Perpetual Futures BUY (LONG) only — Options and Shorting are disabled',
      ],
      confluenceDrivers: ['Zero Simulation Mode', 'Delta Futures BUY-ONLY'],
      agents: offlineAgents,
      topFuturesSetups: [],
      liquidityMap: {
        upperBsl: 0,
        lowerSsl: 0,
        shortLiqResistance: 0,
        longLiqSupport: 0,
        vwap: 0,
        markPrice: 0,
        sweepZone: 'Feed Disconnected',
      },
      guardianCheck,
      healthPct: 0,
      healthChecks: [
        { label: 'Delta Perp WS', ok: false, value: 'Disconnected' },
        { label: 'Mode Policy', ok: true, value: 'Futures BUY-Only' },
        { label: 'AEGIS Shield', ok: !risk.killSwitch, value: risk.killSwitch ? 'Kill ON' : 'Armed' },
        { label: 'SQLite Journal', ok: true, value: 'Ready' },
      ],
    };
  }

  // --- LIVE REAL DATA EVALUATION (STRICTLY FUTURES LONG-ONLY) ---
  let guardianAllowed = true;
  let guardianReason = `AEGIS Clear · Free ₹${Math.round(availableCap).toLocaleString('en-IN')} (Futures BUY-ONLY)`;
  if (risk.killSwitch) {
    guardianAllowed = false;
    guardianReason = 'KILL SWITCH ENGAGED — All Futures entries halted.';
  } else if (dailyLossInr >= risk.dailyLossLimitInr) {
    guardianAllowed = false;
    guardianReason = `Daily loss limit ₹${risk.dailyLossLimitInr.toLocaleString('en-IN')} reached.`;
  } else if (riskState.tradesToday >= risk.maxTradesPerDay) {
    guardianAllowed = false;
    guardianReason = `Max daily trades (${risk.maxTradesPerDay}) reached.`;
  } else if (riskState.consecutiveLosses >= risk.maxConsecutiveLosses) {
    guardianAllowed = false;
    guardianReason = `${riskState.consecutiveLosses} consecutive losses — Reset Streak required.`;
  } else if (cooldownRemainingSec > 0) {
    guardianAllowed = false;
    guardianReason = `Post-loss cooldown active (${cooldownRemainingSec}s remaining).`;
  }

  const guardianCheck: GuardianCheck = {
    allowed: guardianAllowed,
    killSwitch: risk.killSwitch,
    dailyLossUsedPct: round2(dailyLossUsedPct),
    dailyLossLimitInr: risk.dailyLossLimitInr,
    tradesToday: riskState.tradesToday,
    maxTradesPerDay: risk.maxTradesPerDay,
    consecutiveLosses: riskState.consecutiveLosses,
    maxConsecutiveLosses: risk.maxConsecutiveLosses,
    cooldownRemainingSec,
    reason: guardianReason,
  };

  // Bullish LONG-ONLY confluence scoring strictly from real Delta data
  const drivers: string[] = [];
  const invalidations: string[] = [];
  let score = 3.6;

  // 1. Mark Price vs VWAP & Spot Confirmation
  if (inst.markPrice >= inst.vwap && inst.momentum.spotConfirmed) {
    score += 1.2;
    drivers.push('Mark > VWAP + Spot Confirmed');
  } else if (inst.markPrice < inst.vwap) {
    score -= 0.7;
    invalidations.push(`Mark ${fmtUsd(inst.markPrice, dec)} below VWAP ${fmtUsd(inst.vwap, dec)} (wait for VWAP reclaim)`);
  }

  // 2. Real L2 Orderbook Buy Pressure
  if (inst.orderFlow.buyPct >= 55) {
    score += 1.2;
    drivers.push(`L2 Bid Dominance ${inst.orderFlow.buyPct}%`);
  } else if (inst.orderFlow.buyPct <= 44) {
    score -= 0.9;
    invalidations.push(`Sellers dominate L2 book (${inst.orderFlow.sellPct}% asks) — skip LONG`);
  }

  // 3. Real 3m & 15m SMC Bullish Structure
  if (inst.smc.tf3mStructure === 'HH/HL Bullish') {
    score += 1.1;
    drivers.push('3m HH/HL Bullish Structure');
  } else if (inst.smc.tf3mStructure === 'LH/LL Bearish') {
    score -= 1.2;
    invalidations.push('3m LH/LL Bearish trend — LONG-ONLY desk stays flat');
  }

  if (inst.smc.tf15mStructure === 'HTF Bullish BOS') {
    score += 0.9;
    drivers.push('15m HTF Bullish BOS');
  }

  if (inst.smc.sslSweep) {
    score += 0.9;
    drivers.push('SSL Liquidity Sweep Reclaim');
  }

  if (inst.smc.engulfing === 'BULLISH') {
    score += 0.6;
    drivers.push('Bullish Engulfing Candle');
  }

  // 4. Real Perp Basis & Funding Check (avoid overcrowded long funding spikes)
  if (inst.perpBasis >= 0 && inst.fundingRatePct <= 0.05) {
    score += 0.5;
    drivers.push(`Healthy Basis +${inst.perpBasisPct.toFixed(3)}%`);
  } else if (inst.fundingRatePct > 0.08) {
    score -= 0.6;
    invalidations.push(`Elevated funding (${inst.fundingRatePct.toFixed(3)}%) — crowded longs`);
  }

  // 5. Real Momentum (15s / 60s)
  if (inst.momentum.s15 > 0.01 && inst.momentum.s60 >= 0) {
    score += 0.5;
    drivers.push(`Upward Momentum +${inst.momentum.s15.toFixed(2)}%`);
  }

  // Traps & Regime Veto / Chop Filters
  const isBearishRegime = inst.regime.type === 'TRENDING_DOWN';
  const isChop = inst.regime.isConsolidating;
  const deadCatVeto = strategy.blockDeadCatBounce && inst.smc.deadCatBounceTrap;
  const buyWallVeto = inst.orderFlow.buyWallTrap;

  if (isChop) {
    score = Math.min(score, 5.1);
    invalidations.unshift(`Consolidation / Chop active (ER ${inst.regime.efficiencyRatio.toFixed(2)}) — Futures BUY skipped`);
  }
  if (isBearishRegime) {
    score = Math.min(score, 4.4);
    invalidations.unshift('Downtrend regime — Futures BUY-ONLY policy prohibits shorting or counter-trend longs');
  }
  if (deadCatVeto) {
    invalidations.unshift('Dead-Cat Bounce trap detected below VWAP — VETO');
  }
  if (buyWallVeto) {
    invalidations.unshift('Upper Ask/Buy-Wall spoof trap detected — VETO');
  }

  const sizing = calculateFuturesLongSizing(
    inst,
    availableCap,
    strategy.leverage,
    strategy.marginAllocPct,
  );
  if (!sizing.affordable) {
    invalidations.push(sizing.reason);
  }

  if (invalidations.length === 0) {
    invalidations.push(`Invalidation if 3m candle closes below VWAP ${fmtUsd(inst.vwap, dec)}`);
    invalidations.push(`Hard stop loss protects ${strategy.fixedSlPct}% of isolated margin`);
  }

  const convictionScore = round2(clamp(score, 1.0, 9.9));
  const convictionPct = Math.round(convictionScore * 10);

  let coreState: CoreState = 'SCANNING';
  let action: SevenAgentResult['action'] = 'HOLD';

  if (!guardianAllowed || deadCatVeto || buyWallVeto) {
    coreState = 'VETO';
    action = 'VETO';
  } else if (
    !isChop &&
    !isBearishRegime &&
    convictionScore >= strategy.minConvictionScore &&
    inst.directionBias === 'LONG' &&
    sizing.affordable
  ) {
    coreState = 'BUY_LONG';
    action = 'BUY_LONG';
  } else {
    coreState = 'SCANNING';
    action = 'HOLD';
  }

  // Build Top Futures Long Setups across all 5 live pairs (ranked by score & affordability)
  const universe = allInstruments ? Object.values(allInstruments) : [inst];
  const topFuturesSetups: FuturesSetupPick[] = universe
    .filter((u) => u.hasLiveData && u.markPrice > 0)
    .map((u) => {
      const s = calculateFuturesLongSizing(u, availableCap, strategy.leverage, strategy.marginAllocPct);
      const isBull = u.directionBias === 'LONG' && !u.regime.isConsolidating && u.regime.type !== 'TRENDING_DOWN';
      const pct = clamp(
        Math.round(
          (u.id === inst.id ? convictionScore : u.confluenceScore) * 10 + (s.affordable ? 4 : -15),
        ),
        12,
        99,
      );
      const edge = !s.affordable
        ? `Needs ₹${Math.round(s.marginInr + ROUND_TRIP_CHARGES_INR)} (> Free ₹${Math.round(availableCap)})`
        : u.regime.isConsolidating
          ? 'CHOP · Waiting for Breakout'
          : u.regime.type === 'TRENDING_DOWN'
            ? 'Downtrend · Wait for Reversal'
            : isBull
              ? `${s.contracts} cts @ ${s.leverage}x · LONG Ready`
              : `${s.contracts} cts @ ${s.leverage}x · Scanning`;
      return {
        symbol: `${u.id} PERP`,
        instrumentId: u.id,
        side: 'LONG' as const,
        markPrice: u.markPrice,
        leverage: s.leverage,
        contracts: s.contracts,
        notionalUsd: s.notionalUsd,
        marginInr: s.marginInr,
        liqPrice: s.liqPrice,
        fundingRatePct: u.fundingRatePct,
        scorePct: pct,
        edge,
        affordable: s.affordable,
      };
    })
    .sort((a, b) => {
      if (a.affordable !== b.affordable) return a.affordable ? -1 : 1;
      return b.scorePct - a.scorePct;
    })
    .slice(0, 4);

  const sweepZone = inst.smc.sslSweep
    ? 'SSL Sweep Reclaimed (Long Zone)'
    : inst.smc.bslSweep
      ? 'Upper BSL Resistance Swept'
      : inst.markPrice > inst.vwap
        ? 'Above VWAP · Long Momentum'
        : 'Below VWAP · Waiting for Reclaim';

  const agents: AgentEvaluation[] = [
    {
      id: 'scout',
      name: 'Scout',
      role: 'Delta Perp WS',
      status: deltaStatus.connected ? 'ACTIVE' : 'OFFLINE',
      confidencePct: clamp(Math.round(78 + Math.min(20, Math.abs(inst.momentum.s15) * 40)), 50, 99),
      summary: `Live Delta ${inst.id} Mark ${fmtUsd(inst.markPrice, dec)} vs Spot ${fmtUsd(inst.spotPrice, dec)} (Basis ${inst.perpBasis >= 0 ? '+' : '-'}$${Math.abs(inst.perpBasis).toFixed(dec)}).`,
      metricLabel: 'WS',
      metricValue: `${deltaStatus.wsLatencyMs}ms`,
    },
    {
      id: 'cartographer',
      name: 'Cartographer',
      role: 'SMC & Liq Map',
      status: deadCatVeto ? 'VETO' : isChop ? 'CAUTION' : inst.smc.tf3mStructure === 'HH/HL Bullish' ? 'ACTIVE' : 'NOMINAL',
      confidencePct: deadCatVeto ? 25 : isChop ? 45 : inst.smc.tf3mStructure === 'HH/HL Bullish' ? 88 : 60,
      summary: `3m ${inst.smc.tf3mStructure} | 15m ${inst.smc.tf15mStructure} | BSL ${fmtUsd(inst.smc.upperBsl, dec)} / SSL ${fmtUsd(inst.smc.lowerSsl, dec)}.`,
      metricLabel: 'ER',
      metricValue: inst.regime.efficiencyRatio.toFixed(2),
    },
    {
      id: 'hunter',
      name: 'Hunter',
      role: 'L2 Orderbook Flow',
      status: buyWallVeto ? 'VETO' : inst.orderFlow.buyPct >= 55 ? 'ACTIVE' : 'NOMINAL',
      confidencePct: clamp(inst.orderFlow.buyPct, 30, 96),
      summary: `Real L2 Book: ${inst.orderFlow.buyPct}% Bids / ${inst.orderFlow.sellPct}% Asks · Spread ${inst.orderFlow.spreadBps.toFixed(1)} bps · Funding ${inst.fundingRatePct.toFixed(4)}%.`,
      metricLabel: 'Buy%',
      metricValue: `${inst.orderFlow.buyPct}%`,
    },
    {
      id: 'analyst',
      name: 'Analyst',
      role: 'Long-Only Confluence',
      status: action === 'VETO' ? 'VETO' : action === 'BUY_LONG' ? 'ACTIVE' : 'CAUTION',
      confidencePct: convictionPct,
      summary:
        action === 'BUY_LONG'
          ? `High-conviction LONG Futures setup (${convictionScore.toFixed(1)}/10) across SMC, VWAP, and L2 Bids.`
          : `Holding flat (${convictionScore.toFixed(1)}/10) — strictly awaiting bullish Futures BUY setup.`,
      metricLabel: 'Conv',
      metricValue: `${convictionScore.toFixed(1)}/10`,
    },
    {
      id: 'guardian',
      name: 'Guardian',
      role: 'AEGIS Risk & Budget',
      status: !guardianAllowed ? 'VETO' : !sizing.affordable ? 'CAUTION' : 'ACTIVE',
      confidencePct: guardianAllowed ? 96 : 15,
      summary: guardianAllowed ? sizing.reason : guardianReason,
      metricLabel: 'Free',
      metricValue: `₹${Math.round(availableCap)}`,
    },
    {
      id: 'executioner',
      name: 'Executioner',
      role: 'Futures Buy Router',
      status: action === 'BUY_LONG' ? 'ACTIVE' : action === 'VETO' ? 'VETO' : 'NOMINAL',
      confidencePct: sizing.affordable ? 94 : 40,
      summary: `PERP LONG-ONLY (${strategy.leverage}x) · ${sizing.contracts} cts · SL ${strategy.fixedSlPct}% / TP ${strategy.targetPct}% margin ROE · ₹${ROUND_TRIP_CHARGES_INR} chg.`,
      metricLabel: 'Lev',
      metricValue: `${strategy.leverage}x`,
    },
    {
      id: 'chronicler',
      name: 'Chronicler',
      role: 'SQLite Journal',
      status: 'NOMINAL',
      confidencePct: 99,
      summary: `Real Delta trade ledger synced. Open: ${openPositions.length}, Trades today: ${riskState.tradesToday}.`,
      metricLabel: 'DB',
      metricValue: 'SYNCED',
    },
  ];

  const whyThisTrade =
    action === 'BUY_LONG'
      ? `BUY ${inst.id} PERP LONG (${sizing.contracts} cts @ ${strategy.leverage}x · ₹${Math.round(sizing.marginInr)} margin) — Conviction ${convictionScore.toFixed(1)}/10 backed by ${drivers.slice(0, 3).join(', ')}.`
      : action === 'VETO'
        ? `VETO on ${inst.id} PERP — ${invalidations[0] ?? guardianReason}`
        : `Scanning ${inst.id} PERP (Futures BUY-ONLY) — Conviction ${convictionScore.toFixed(1)}/${strategy.minConvictionScore.toFixed(1)}. ${invalidations[0] ?? 'Waiting for bullish breakout above VWAP.'}`;

  const healthChecks = [
    { label: 'Delta Perp WS', ok: deltaStatus.connected, value: `${deltaStatus.wsLatencyMs}ms` },
    { label: 'Mode Policy', ok: true, value: 'Futures BUY-Only' },
    { label: 'AEGIS Shield', ok: guardianAllowed, value: guardianAllowed ? 'Clear' : 'Veto' },
    { label: 'Margin Fit', ok: sizing.affordable, value: sizing.affordable ? `${sizing.contracts} cts` : 'Low Cap' },
  ];
  const healthPct = Math.round((healthChecks.filter((h) => h.ok).length / healthChecks.length) * 100);

  return {
    timestamp,
    instrumentId: inst.id,
    coreState,
    action,
    convictionScore,
    convictionPct,
    whyThisTrade,
    invalidationConditions: invalidations.slice(0, 3),
    confluenceDrivers: drivers.length > 0 ? drivers : ['Real Delta Perp Feed Active'],
    agents,
    topFuturesSetups,
    liquidityMap: {
      upperBsl: inst.smc.upperBsl,
      lowerSsl: inst.smc.lowerSsl,
      shortLiqResistance: inst.futuresProfile.shortLiqZone,
      longLiqSupport: inst.futuresProfile.longLiqZone,
      vwap: inst.vwap,
      markPrice: inst.markPrice,
      sweepZone,
    },
    guardianCheck,
    healthPct,
    healthChecks,
  };
}

export class UltrasonicTradingEngine {
  private journal: UltrasonicJournalDb;
  private states: Map<InstrumentId, InternalPerpState> = new Map();
  private snapshots: Record<InstrumentId, InstrumentSnapshot>;
  private activeInstrument: InstrumentId = 'BTCUSD';
  private positions: PositionRecord[] = [];
  private latestAlert: AlertEvent | null = null;

  constructor(journal: UltrasonicJournalDb) {
    this.journal = journal;
    this.snapshots = {} as Record<InstrumentId, InstrumentSnapshot>;
    for (const spec of PERP_SPECS) {
      const state = this.createEmptyState(spec);
      this.states.set(spec.id, state);
      this.snapshots[spec.id] = this.buildSnapshot(state);
    }
  }

  private createEmptyState(spec: PerpSpec): InternalPerpState {
    return {
      spec,
      hasLiveData: false,
      lastTickAt: null,
      markPrice: 0,
      spotPrice: 0,
      open: 0,
      high24h: 0,
      low24h: 0,
      changePct24h: 0,
      fundingRatePct: 0,
      openInterestUsd: 0,
      openInterestContracts: 0,
      prevOpenInterestUsd: 0,
      contractValue: spec.defaultContractValue,
      tickSize: spec.defaultTickSize,
      bestBid: 0,
      bestAsk: 0,
      bidSize: 0,
      askSize: 0,
      bids: [],
      asks: [],
      tickHistory: [],
      candles3m: [],
      candles15m: [],
    };
  }

  getActiveInstrument(): InstrumentId {
    return this.activeInstrument;
  }

  setActiveInstrument(id: InstrumentId): void {
    if (this.states.has(id)) {
      this.activeInstrument = id;
    }
  }

  logTelemetry(agent: string, level: TelemetryEvent['level'], message: string): void {
    const ev: TelemetryEvent = {
      id: `TEL-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
      time: nowIstTime(),
      agent,
      level,
      message,
    };
    this.journal.appendTelemetry(ev);
  }

  getAvailableCapital(riskState: PersistedRiskState): number {
    const deployed = this.positions.reduce((acc, p) => acc + p.deployedInr, 0);
    return Math.max(0, round2(riskState.carryForwardCapital - deployed));
  }

  /**
   * Ingests a REAL Delta Exchange Perpetual Futures ticker update.
   * Updates mark/spot/basis/funding/OI, marks open LONG positions to real market price,
   * and evaluates auto-exit SL/Target or auto-entry Futures BUY ONLY if enabled.
   */
  ingestRealTicker(ticker: DeltaRealTicker, deltaStatus: DeltaStatus): void {
    const st = this.states.get(ticker.symbol);
    if (!st) return;

    const dec = st.spec.priceDecimals;
    st.hasLiveData = true;
    st.lastTickAt = nowIstTime();
    st.markPrice = roundDec(ticker.markPrice, dec);
    st.spotPrice = roundDec(ticker.spotPrice, dec);
    st.open = roundDec(ticker.open, dec);
    st.high24h = roundDec(ticker.high24h, dec);
    st.low24h = roundDec(ticker.low24h, dec);
    st.changePct24h = round2(ticker.changePct24h);
    st.fundingRatePct = roundDec(ticker.fundingRatePct, 5);
    if (st.openInterestUsd > 0 && ticker.openInterestUsd > 0) {
      st.prevOpenInterestUsd = st.openInterestUsd;
    } else if (st.prevOpenInterestUsd === 0 && ticker.openInterestUsd > 0) {
      st.prevOpenInterestUsd = ticker.openInterestUsd;
    }
    st.openInterestUsd = round2(ticker.openInterestUsd);
    st.openInterestContracts = round2(ticker.openInterestContracts);
    if (ticker.contractValue > 0) st.contractValue = ticker.contractValue;
    if (ticker.tickSize > 0) st.tickSize = ticker.tickSize;
    st.bestBid = roundDec(ticker.bestBid, dec);
    st.bestAsk = roundDec(ticker.bestAsk, dec);
    if (ticker.bidSize > 0) st.bidSize = ticker.bidSize;
    if (ticker.askSize > 0) st.askSize = ticker.askSize;

    st.tickHistory.push({ price: st.markPrice, ts: ticker.timestampMs });
    if (st.tickHistory.length > 180) {
      st.tickHistory.shift();
    }

    // Update latest real 3m candle close/high/low with live real mark price
    if (st.candles3m.length > 0) {
      const last = st.candles3m[st.candles3m.length - 1];
      last.close = st.markPrice;
      if (st.markPrice > last.high) last.high = st.markPrice;
      if (st.markPrice < last.low) last.low = st.markPrice;
    }

    this.snapshots[ticker.symbol] = this.buildSnapshot(st);

    // Update open LONG positions on this real ticker & run Executioner protection
    const strategy = this.journal.getStrategyConfig();
    const risk = this.journal.getRiskConfig();
    const riskState = this.journal.getRiskState();
    this.updateOpenPositionsForSymbol(ticker.symbol, strategy, risk, riskState);

    // Autonomous Futures BUY-ONLY entry (strictly requires real live feed + autoExecute ON + no open position)
    if (deltaStatus.connected && strategy.autoExecute && this.positions.length === 0) {
      const realized = this.journal.getTotalRealizedPnl();
      const ev = evaluate_seven_agents(
        this.snapshots[ticker.symbol],
        strategy,
        risk,
        this.journal.getRiskState(),
        realized,
        this.positions,
        deltaStatus,
        this.snapshots,
      );
      if (ev.action === 'BUY_LONG' && ev.guardianCheck.allowed) {
        this.executeLongFuturesOrder(
          ticker.symbol,
          strategy,
          this.journal.getRiskState(),
          ev.convictionScore,
          'Autonomous UltrasonicOS Futures BUY',
        );
      }
    }
  }

  ingestRealOrderBook(book: DeltaRealOrderBook): void {
    const st = this.states.get(book.symbol);
    if (!st) return;
    st.bids = book.bids.filter((l) => l.price > 0 && l.size >= 0).slice(0, 5);
    st.asks = book.asks.filter((l) => l.price > 0 && l.size >= 0).slice(0, 5);
    if (st.bids[0]) {
      st.bestBid = st.bids[0].price;
      st.bidSize = st.bids[0].size;
    }
    if (st.asks[0]) {
      st.bestAsk = st.asks[0].price;
      st.askSize = st.asks[0].size;
    }
    if (st.hasLiveData) {
      this.snapshots[book.symbol] = this.buildSnapshot(st);
    }
  }

  ingestRealCandles(symbol: InstrumentId, tf: '3m' | '15m', candles: SmcCandle[]): void {
    const st = this.states.get(symbol);
    if (!st || candles.length === 0) return;
    if (tf === '3m') {
      st.candles3m = candles;
    } else {
      st.candles15m = candles;
    }
    if (st.hasLiveData) {
      this.snapshots[symbol] = this.buildSnapshot(st);
    }
  }

  private buildSnapshot(st: InternalPerpState): InstrumentSnapshot {
    const { spec } = st;
    const dec = spec.priceDecimals;

    if (!st.hasLiveData || st.markPrice <= 0) {
      return {
        id: spec.id,
        name: spec.name,
        exchange: 'DELTA',
        contractType: 'PERP',
        sessionWindow: spec.sessionWindow,
        hasLiveData: false,
        lastTickAt: null,
        markPrice: 0,
        spotPrice: 0,
        open: 0,
        high24h: 0,
        low24h: 0,
        changePct: 0,
        vwap: 0,
        sparkline: [],
        perpBasis: 0,
        perpBasisPct: 0,
        fundingRatePct: 0,
        contractValue: st.contractValue,
        tickSize: st.tickSize,
        priceDecimals: dec,
        bestBid: 0,
        bestAsk: 0,
        bidSize: 0,
        askSize: 0,
        orderBook: { bids: [], asks: [] },
        momentum: { s5: 0, s15: 0, s60: 0, basisAgreementPct: 0, spotConfirmed: false },
        orderFlow: { buyPct: 50, sellPct: 50, spreadBps: 0, absorptionDetected: false, buyWallTrap: false, netDelta: 0 },
        futuresProfile: {
          fundingRatePct: 0,
          openInterestUsd: 0,
          openInterestContracts: 0,
          oiTrend: 'NEUTRAL',
          shortLiqZone: 0,
          longLiqZone: 0,
          longShortBiasPct: 50,
        },
        smc: {
          tf3mStructure: 'Awaiting Feed',
          tf15mStructure: 'Awaiting Feed',
          bos: false,
          choch: false,
          engulfing: 'NONE',
          bslSweep: false,
          sslSweep: false,
          deadCatBounceTrap: false,
          upperBsl: 0,
          lowerSsl: 0,
          candles3m: [],
          candles15m: [],
        },
        regime: {
          type: 'OFFLINE',
          label: 'Feed Disconnected',
          isConsolidating: true,
          efficiencyRatio: 0,
          rangeCompression: 0,
        },
        confluenceScore: 0,
        directionBias: 'NEUTRAL',
      };
    }

    // Real VWAP from real 3m candles (volume-weighted typical price)
    let vwap = st.open || st.markPrice;
    if (st.candles3m.length > 0) {
      let pvSum = 0;
      let vSum = 0;
      for (const c of st.candles3m) {
        const typ = (c.high + c.low + c.close) / 3;
        const vol = Math.max(1, c.volume ?? 1);
        pvSum += typ * vol;
        vSum += vol;
      }
      if (vSum > 0) vwap = roundDec(pvSum / vSum, dec);
    }

    const perpBasis = roundDec(st.markPrice - st.spotPrice, dec);
    const perpBasisPct = roundDec((perpBasis / Math.max(0.00001, st.spotPrice)) * 100, 4);

    // Real momentum from timestamped tick history (or recent candles if few ticks yet)
    const nowTs = st.tickHistory.length > 0 ? st.tickHistory[st.tickHistory.length - 1].ts : Date.now();
    const priceAtAgo = (secAgo: number): number => {
      const targetTs = nowTs - secAgo * 1000;
      for (let i = st.tickHistory.length - 1; i >= 0; i--) {
        if (st.tickHistory[i].ts <= targetTs) {
          return st.tickHistory[i].price;
        }
      }
      if (st.tickHistory.length > 0) return st.tickHistory[0].price;
      if (st.candles3m.length >= 2) return st.candles3m[st.candles3m.length - 2].close;
      return st.markPrice;
    };
    const pctSince = (base: number) =>
      base > 0 ? roundDec(((st.markPrice - base) / base) * 100, 3) : 0;

    const s5 = pctSince(priceAtAgo(5));
    const s15 = pctSince(priceAtAgo(15));
    const s60 = pctSince(priceAtAgo(60));
    const spotConfirmed =
      (st.markPrice >= vwap && st.spotPrice >= vwap * 0.999) ||
      (st.markPrice < vwap && st.spotPrice <= vwap * 1.001);
    const basisAgreementPct = clamp(
      Math.round(100 - Math.min(80, Math.abs(perpBasisPct) * 120)),
      20,
      100,
    );

    // Real Orderbook Flow (Bids vs Asks)
    const totalBidDepth =
      st.bids.length > 0
        ? st.bids.reduce((acc, l) => acc + Math.max(0, l.size), 0)
        : Math.max(1, st.bidSize);
    const totalAskDepth =
      st.asks.length > 0
        ? st.asks.reduce((acc, l) => acc + Math.max(0, l.size), 0)
        : Math.max(1, st.askSize);
    const totalDepth = Math.max(1, totalBidDepth + totalAskDepth);
    const buyPct = clamp(Math.round((totalBidDepth / totalDepth) * 100), 5, 95);
    const sellPct = 100 - buyPct;
    const netDelta = Math.round(totalBidDepth - totalAskDepth);
    const spreadBps =
      st.bestAsk > 0 && st.bestBid > 0 && st.markPrice > 0
        ? round2(((st.bestAsk - st.bestBid) / st.markPrice) * 10_000)
        : 0;
    const absorptionDetected = buyPct >= 62 && s15 >= -0.02;
    const buyWallTrap =
      st.asks.length >= 2 &&
      st.asks[0].size > totalBidDepth * 2.5 &&
      s15 < 0;

    // Real 3m & 15m SMC structure analysis from authentic Delta OHLC candles
    const c3 = st.candles3m;
    const c15 = st.candles15m;
    const highs3 = c3.length > 0 ? c3.map((c) => c.high) : [st.high24h || st.markPrice];
    const lows3 = c3.length > 0 ? c3.map((c) => c.low) : [st.low24h || st.markPrice];
    const upperBsl = roundDec(Math.max(...highs3, st.markPrice), dec);
    const lowerSsl = roundDec(Math.min(...lows3, st.markPrice), dec);

    let tf3mStructure: InstrumentSnapshot['smc']['tf3mStructure'] = 'Range Sweep';
    let bos = false;
    let choch = false;
    let engulfing: 'BULLISH' | 'BEARISH' | 'NONE' = 'NONE';
    let sslSweep = false;
    let bslSweep = false;
    let deadCatBounceTrap = false;

    if (c3.length >= 4) {
      const last = c3[c3.length - 1];
      const prev = c3[c3.length - 2];
      const prev2 = c3[c3.length - 3];
      const recentHigh = Math.max(...c3.slice(-6, -1).map((c) => c.high));
      const recentLow = Math.min(...c3.slice(-6, -1).map((c) => c.low));

      if (last.close > prev.high && last.low >= prev.low) {
        tf3mStructure = 'HH/HL Bullish';
        bos = last.close > recentHigh;
      } else if (last.close < prev.low && last.high <= prev.high) {
        tf3mStructure = 'LH/LL Bearish';
        bos = last.close < recentLow;
      } else if (last.close > prev2.close && last.close >= vwap) {
        tf3mStructure = 'HH/HL Bullish';
      } else if (last.close < prev2.close && last.close < vwap) {
        tf3mStructure = 'LH/LL Bearish';
      }

      if (last.close > last.open && prev.close < prev.open && last.close > prev.open && last.open <= prev.close) {
        engulfing = 'BULLISH';
      } else if (last.close < last.open && prev.close > prev.open && last.close < prev.open && last.open >= prev.close) {
        engulfing = 'BEARISH';
      }

      sslSweep = last.low <= recentLow && last.close > recentLow && last.close >= last.open;
      bslSweep = last.high >= recentHigh && last.close < recentHigh && last.close < last.open;
      choch = (tf3mStructure === 'HH/HL Bullish' && prev2.close < prev2.open) || sslSweep;
      deadCatBounceTrap =
        st.markPrice < vwap &&
        last.close > last.open &&
        prev.close < prev.open &&
        buyPct < 45 &&
        st.changePct24h < -1.2;
    }

    let tf15mStructure: InstrumentSnapshot['smc']['tf15mStructure'] = 'HTF CHoCH Shift';
    if (c15.length >= 3) {
      const first15 = c15[0].close;
      const last15 = c15[c15.length - 1].close;
      if (last15 > first15 * 1.0015) tf15mStructure = 'HTF Bullish BOS';
      else if (last15 < first15 * 0.9985) tf15mStructure = 'HTF Bearish BOS';
    }

    // Real Efficiency Ratio (Kaufman ER) over real 3m candles to detect Chop vs Trend
    let efficiencyRatio = 0.5;
    let rangeCompression = 0.5;
    if (c3.length >= 5) {
      const slice = c3.slice(-10);
      const netMove = Math.abs(slice[slice.length - 1].close - slice[0].close);
      let pathLen = 0;
      for (let i = 1; i < slice.length; i++) {
        pathLen += Math.abs(slice[i].close - slice[i - 1].close);
      }
      efficiencyRatio = pathLen > 0 ? round2(clamp(netMove / pathLen, 0, 1)) : 0;
      const spanPct = ((upperBsl - lowerSsl) / Math.max(0.00001, st.markPrice)) * 100;
      rangeCompression = round2(clamp(1 - spanPct / 1.5, 0, 1));
    }

    const isConsolidating = efficiencyRatio < 0.28;
    let regimeType: MarketRegimeType = 'CONSOLIDATING';
    let regimeLabel = 'Consolidating / Chop';
    if (sslSweep) {
      regimeType = 'SWEEP_REVERSAL';
      regimeLabel = 'SSL Sweep Reversal';
    } else if (!isConsolidating && st.markPrice >= vwap && tf3mStructure !== 'LH/LL Bearish') {
      regimeType = 'TRENDING_UP';
      regimeLabel = 'Trending Up (Bullish)';
    } else if (!isConsolidating && st.markPrice < vwap && tf3mStructure === 'LH/LL Bearish') {
      regimeType = 'TRENDING_DOWN';
      regimeLabel = 'Trending Down (Stay Flat)';
    }

    // Real Open Interest & Liquidation Clusters
    const oiDelta = st.openInterestUsd - st.prevOpenInterestUsd;
    let oiTrend: InstrumentSnapshot['futuresProfile']['oiTrend'] = 'NEUTRAL';
    if (st.markPrice >= vwap && oiDelta >= 0) oiTrend = 'LONG_BUILDUP';
    else if (st.markPrice >= vwap && oiDelta < 0) oiTrend = 'SHORT_COVERING';
    else if (st.markPrice < vwap && oiDelta >= 0) oiTrend = 'SHORT_BUILDUP';
    else oiTrend = 'LONG_UNWINDING';

    const shortLiqZone = roundDec(Math.max(upperBsl, st.markPrice * 1.006), dec);
    const longLiqZone = roundDec(Math.min(lowerSsl, st.markPrice * 0.994), dec);

    // Quick confluence estimate for scanner ranking (LONG-ONLY)
    let quickScore = 4.0;
    if (st.markPrice >= vwap) quickScore += 1.4;
    if (buyPct >= 55) quickScore += 1.2;
    if (tf3mStructure === 'HH/HL Bullish') quickScore += 1.2;
    if (tf15mStructure === 'HTF Bullish BOS') quickScore += 0.8;
    if (sslSweep) quickScore += 0.8;
    if (isConsolidating || regimeType === 'TRENDING_DOWN') quickScore = Math.min(quickScore, 4.8);
    const confluenceScore = round2(clamp(quickScore, 1, 9.8));

    const directionBias: 'LONG' | 'NEUTRAL' =
      !isConsolidating &&
      regimeType !== 'TRENDING_DOWN' &&
      st.markPrice >= vwap &&
      (tf3mStructure === 'HH/HL Bullish' || sslSweep || buyPct >= 55)
        ? 'LONG'
        : 'NEUTRAL';

    const sparkline =
      c3.length >= 2
        ? c3.slice(-14).map((c) => c.close)
        : st.tickHistory.slice(-14).map((t) => t.price);

    return {
      id: spec.id,
      name: spec.name,
      exchange: 'DELTA',
      contractType: 'PERP',
      sessionWindow: spec.sessionWindow,
      hasLiveData: true,
      lastTickAt: st.lastTickAt,
      markPrice: st.markPrice,
      spotPrice: st.spotPrice,
      open: st.open,
      high24h: st.high24h,
      low24h: st.low24h,
      changePct: st.changePct24h,
      vwap,
      sparkline,
      perpBasis,
      perpBasisPct,
      fundingRatePct: st.fundingRatePct,
      contractValue: st.contractValue,
      tickSize: st.tickSize,
      priceDecimals: dec,
      bestBid: st.bestBid,
      bestAsk: st.bestAsk,
      bidSize: st.bidSize,
      askSize: st.askSize,
      orderBook: {
        bids: st.bids,
        asks: st.asks,
      },
      momentum: {
        s5,
        s15,
        s60,
        basisAgreementPct,
        spotConfirmed,
      },
      orderFlow: {
        buyPct,
        sellPct,
        spreadBps,
        absorptionDetected,
        buyWallTrap,
        netDelta,
      },
      futuresProfile: {
        fundingRatePct: st.fundingRatePct,
        openInterestUsd: st.openInterestUsd,
        openInterestContracts: st.openInterestContracts,
        oiTrend,
        shortLiqZone,
        longLiqZone,
        longShortBiasPct: buyPct,
      },
      smc: {
        tf3mStructure,
        tf15mStructure,
        bos,
        choch,
        engulfing,
        bslSweep,
        sslSweep,
        deadCatBounceTrap,
        upperBsl,
        lowerSsl,
        candles3m: c3,
        candles15m: c15,
      },
      regime: {
        type: regimeType,
        label: regimeLabel,
        isConsolidating,
        efficiencyRatio,
        rangeCompression,
      },
      confluenceScore,
      directionBias,
    };
  }

  /**
   * Executes a Perpetual Futures BUY (LONG) position ONLY.
   * Strictly requires real live markPrice data and margin fitting within available INR capital.
   */
  executeLongFuturesOrder(
    instrumentId: InstrumentId,
    strategy: StrategyConfig,
    riskState: PersistedRiskState,
    convictionScore: number,
    note = 'Delta Futures BUY',
    overrideLeverage?: number,
  ): PositionRecord | null {
    const inst = this.snapshots[instrumentId];
    if (!inst || !inst.hasLiveData || inst.markPrice <= 0) return null;

    const availableCap = this.getAvailableCapital(riskState);
    const leverage = clamp(overrideLeverage ?? strategy.leverage, 1, 25);
    const sizing = calculateFuturesLongSizing(
      inst,
      availableCap,
      leverage,
      strategy.marginAllocPct,
    );
    if (!sizing.affordable || sizing.contracts < 1) {
      return null;
    }

    const dec = inst.priceDecimals;
    const entryPrice = inst.markPrice;
    const now = Date.now();
    const slPricePct = (strategy.fixedSlPct / 100) / leverage;
    const trailPricePct = (strategy.trailingSlPct / 100) / leverage;
    const catPricePct = (strategy.catastropheSlPct / 100) / leverage;
    const tpPricePct = (strategy.targetPct / 100) / leverage;

    const pos: PositionRecord = {
      id: `POS-${Date.now().toString().slice(-6)}`,
      instrumentId,
      symbol: `${instrumentId} PERP`,
      side: 'LONG',
      qty: sizing.contracts,
      leverage,
      contractValue: inst.contractValue,
      deployedInr: sizing.marginInr,
      notionalUsd: sizing.notionalUsd,
      entryPrice,
      currentPrice: entryPrice,
      peakPrice: entryPrice,
      liqPrice: sizing.liqPrice,
      fixedSl: roundDec(entryPrice * (1 - slPricePct), dec),
      trailingSl: roundDec(entryPrice * (1 - trailPricePct), dec),
      catastropheSl: roundDec(entryPrice * (1 - catPricePct), dec),
      targetPrice: roundDec(entryPrice * (1 + tpPricePct), dec),
      openedAt: now,
      minHoldUntil: now + strategy.minScalpHoldSec * 1000,
      wickProtectUntil: now + strategy.wickProtectionSec * 1000,
      grossUnrealizedPnl: 0,
      estCharges: ROUND_TRIP_CHARGES_INR,
      unrealizedPnl: -ROUND_TRIP_CHARGES_INR,
      mode: strategy.executionMode,
      convictionScore,
    };

    this.positions.unshift(pos);

    const nextRiskState: PersistedRiskState = {
      ...riskState,
      tradesToday: riskState.tradesToday + 1,
    };
    this.journal.saveRiskState(nextRiskState);

    this.latestAlert = {
      id: `ALR-${Date.now()}`,
      type: 'ENTRY',
      title: `FUTURES BUY LONG · ${pos.symbol}`,
      body: `${pos.qty} cts @ ${fmtUsd(entryPrice, dec)} (${leverage}x · ₹${Math.round(pos.deployedInr).toLocaleString('en-IN')} margin) · SL ${fmtUsd(pos.fixedSl, dec)} · Chg ₹${ROUND_TRIP_CHARGES_INR}`,
      timestamp: nowIstTime(),
    };

    this.logTelemetry(
      'Executioner',
      'EXEC',
      `${note}: BUY LONG ${pos.symbol} x${pos.qty} (${leverage}x) @ ${fmtUsd(entryPrice, dec)} (₹${Math.round(pos.deployedInr)} margin + ₹${ROUND_TRIP_CHARGES_INR} chg)`,
    );

    return pos;
  }

  closePosition(
    positionId: string,
    reason: TradeRecord['exitReason'],
    risk: RiskConfig,
    riskState: PersistedRiskState,
  ): TradeRecord | null {
    const idx = this.positions.findIndex((p) => p.id === positionId);
    if (idx === -1) return null;

    const pos = this.positions[idx];
    this.positions.splice(idx, 1);

    const inst = this.snapshots[pos.instrumentId];
    const dec = inst?.priceDecimals ?? 2;
    const grossPnl = round2(
      (pos.currentPrice - pos.entryPrice) * pos.qty * pos.contractValue * USD_INR_RATE,
    );
    const charges = ROUND_TRIP_CHARGES_INR;
    const netPnl = round2(grossPnl - charges);
    const deployedValue = Math.max(0.01, pos.deployedInr);
    const pnlPct = round2((netPnl / deployedValue) * 100);

    const trade: TradeRecord = {
      id: `TRD-${Date.now().toString().slice(-6)}`,
      instrumentId: pos.instrumentId,
      symbol: pos.symbol,
      side: 'LONG',
      qty: pos.qty,
      leverage: pos.leverage,
      entryPrice: pos.entryPrice,
      exitPrice: pos.currentPrice,
      deployedInr: pos.deployedInr,
      grossPnl,
      charges,
      pnl: netPnl,
      pnlPct,
      exitReason: reason,
      openedAt: new Date(pos.openedAt).toISOString(),
      closedAt: new Date().toISOString(),
      mode: pos.mode,
      convictionScore: pos.convictionScore,
      notes: `Delta Perp LONG exit (${reason}) · ${pos.leverage}x · Gross ${grossPnl >= 0 ? '+' : ''}₹${grossPnl.toFixed(0)} - ₹${charges} chg`,
    };

    this.journal.recordTrade(trade);

    const isLoss = netPnl < 0;
    const nextLosses = isLoss ? riskState.consecutiveLosses + 1 : 0;
    const nextRiskState: PersistedRiskState = {
      ...riskState,
      carryForwardCapital: round2(riskState.carryForwardCapital + netPnl),
      consecutiveLosses: nextLosses,
      cooldownUntilMs: isLoss
        ? Date.now() + risk.cooldownAfterLossSec * 1000
        : riskState.cooldownUntilMs,
    };
    this.journal.saveRiskState(nextRiskState);

    this.latestAlert = {
      id: `ALR-${Date.now()}`,
      type: 'EXIT',
      title: `${reason.replace('_', ' ')} · ${pos.symbol}`,
      body: `Closed LONG @ ${fmtUsd(pos.currentPrice, dec)} · Net ${netPnl >= 0 ? '+' : ''}₹${netPnl.toFixed(0)} (${pnlPct >= 0 ? '+' : ''}${pnlPct.toFixed(1)}%) after ₹${charges} chg`,
      pnl: netPnl,
      timestamp: nowIstTime(),
    };

    this.logTelemetry(
      'Chronicler',
      isLoss ? 'WARN' : 'EXEC',
      `Closed LONG ${pos.symbol} (${reason}): Net ${netPnl >= 0 ? '+' : ''}₹${netPnl.toFixed(0)} (Gross ₹${grossPnl.toFixed(0)} - ₹${charges} chg)`,
    );

    return trade;
  }

  private updateOpenPositionsForSymbol(
    symbol: InstrumentId,
    strategy: StrategyConfig,
    risk: RiskConfig,
    riskState: PersistedRiskState,
  ): void {
    const inst = this.snapshots[symbol];
    if (!inst || !inst.hasLiveData || inst.markPrice <= 0) return;

    const now = Date.now();
    const dec = inst.priceDecimals;
    const toClose: { id: string; reason: TradeRecord['exitReason'] }[] = [];

    for (const pos of this.positions) {
      if (pos.instrumentId !== symbol) continue;

      pos.currentPrice = inst.markPrice;
      if (pos.currentPrice > pos.peakPrice) {
        pos.peakPrice = pos.currentPrice;
        const trailMove = (strategy.trailingSlPct / 100) / Math.max(1, pos.leverage);
        pos.trailingSl = Math.max(
          pos.trailingSl,
          roundDec(pos.peakPrice * (1 - trailMove), dec),
        );
      }

      pos.grossUnrealizedPnl = round2(
        (pos.currentPrice - pos.entryPrice) * pos.qty * pos.contractValue * USD_INR_RATE,
      );
      pos.estCharges = ROUND_TRIP_CHARGES_INR;
      pos.unrealizedPnl = round2(pos.grossUnrealizedPnl - ROUND_TRIP_CHARGES_INR);

      if (risk.killSwitch) {
        toClose.push({ id: pos.id, reason: 'KILL_SWITCH' });
      } else if (pos.currentPrice <= pos.catastropheSl) {
        toClose.push({ id: pos.id, reason: 'CATASTROPHE_SL' });
      } else if (pos.currentPrice >= pos.targetPrice) {
        toClose.push({ id: pos.id, reason: 'TARGET' });
      } else if (now >= pos.wickProtectUntil && pos.currentPrice <= pos.fixedSl) {
        toClose.push({ id: pos.id, reason: 'FIXED_SL' });
      } else if (now >= pos.minHoldUntil && pos.currentPrice <= pos.trailingSl) {
        toClose.push({ id: pos.id, reason: 'TRAILING_SL' });
      }
    }

    let currentState = riskState;
    for (const c of toClose) {
      this.closePosition(c.id, c.reason, risk, currentState);
      currentState = this.journal.getRiskState();
    }
  }

  resetGuardianStreak(): void {
    const rs = this.journal.getRiskState();
    rs.consecutiveLosses = 0;
    rs.cooldownUntilMs = 0;
    this.journal.saveRiskState(rs);
    this.logTelemetry('Guardian', 'INFO', 'AEGIS consecutive loss streak & cooldown reset to 0.');
  }

  triggerTestAlert(): AlertEvent {
    const inst = this.snapshots[this.activeInstrument];
    const dec = inst.priceDecimals;
    const alert: AlertEvent = {
      id: `ALR-TEST-${Date.now()}`,
      type: 'TEST',
      title: `Delta Futures Desk Alert · ${inst.id}`,
      body: inst.hasLiveData
        ? `Mark ${fmtUsd(inst.markPrice, dec)} · Funding ${inst.fundingRatePct.toFixed(4)}% · Futures BUY-ONLY active.`
        : `Delta Exchange feed disconnected · Zero simulation active · Connect Delta Feed to trade.`,
      timestamp: nowIstTime(),
    };
    this.latestAlert = alert;
    return alert;
  }

  /**
   * Evaluates A/B/C/D Futures LONG-ONLY strategies strictly on REAL Delta Exchange historical candles.
   * Returns empty array if Delta Exchange feed is not connected (never fabricates fake backtest results).
   */
  runBacktestABCD(instrumentId: InstrumentId): BacktestVariant[] {
    const inst = this.snapshots[instrumentId];
    if (!inst || !inst.hasLiveData || inst.smc.candles3m.length < 6) {
      return [];
    }

    const candles = inst.smc.candles3m;
    const strategy = this.journal.getStrategyConfig();
    const risk = this.journal.getRiskConfig();
    const leverage = strategy.leverage;
    const sizing = calculateFuturesLongSizing(
      inst,
      risk.startingCapital,
      leverage,
      strategy.marginAllocPct,
    );
    const qty = Math.max(1, sizing.contracts);
    const inrPerUsd = qty * inst.contractValue * USD_INR_RATE;

    const evalProfile = (
      code: 'A' | 'B' | 'C' | 'D',
      name: string,
      description: string,
      requireAboveVwap: boolean,
      requireBullBody: boolean,
      useTrailingTarget: boolean,
    ): BacktestVariant => {
      let trades = 0;
      let wins = 0;
      let grossProfit = 0;
      let grossLoss = 0;
      let equity = 0;
      let peak = 0;
      let maxDd = 0;
      const rets: number[] = [];

      for (let i = 1; i < candles.length - 1; i++) {
        const prev = candles[i - 1];
        const cur = candles[i];
        const next = candles[i + 1];
        const breakout = cur.close > prev.high || cur.close > cur.open;
        if (!breakout) continue;
        if (requireAboveVwap && cur.close < inst.vwap) continue;
        if (requireBullBody && cur.close <= cur.open) continue;

        const entry = cur.close;
        const exit = useTrailingTarget
          ? Math.max(next.close, Math.min(next.high, entry * (1 + (strategy.targetPct / 100) / leverage)))
          : next.close;
        const rawPnl = (exit - entry) * inrPerUsd;
        const net = round2(rawPnl - ROUND_TRIP_CHARGES_INR);
        trades += 1;
        rets.push(net);
        equity += net;
        if (equity > peak) peak = equity;
        maxDd = Math.max(maxDd, peak - equity);
        if (net > 0) {
          wins += 1;
          grossProfit += net;
        } else {
          grossLoss += Math.abs(net);
        }
      }

      const winRatePct = trades > 0 ? round2((wins / trades) * 100) : 0;
      const profitFactor =
        grossLoss > 0 ? round2(grossProfit / grossLoss) : grossProfit > 0 ? 3.5 : 0;
      const maxDrawdownPct = round2((maxDd / Math.max(1, risk.startingCapital)) * 100);
      const mean = trades > 0 ? equity / trades : 0;
      const variance =
        trades > 1
          ? rets.reduce((acc, r) => acc + (r - mean) ** 2, 0) / (trades - 1)
          : 1;
      const sharpe = trades > 0 ? round2(mean / Math.max(1, Math.sqrt(variance))) : 0;

      return {
        code,
        name,
        description,
        trades,
        winRatePct,
        netPnlInr: round2(equity),
        profitFactor,
        maxDrawdownPct,
        sharpe,
      };
    };

    return [
      evalProfile('A', 'A · Naive Breakout Long', 'Enters Futures LONG on every 3m green/breakout bar (no filters).', false, false, false),
      evalProfile('B', 'B · +VWAP Long Filter', 'Only buys Perpetual Futures above real session VWAP.', true, false, false),
      evalProfile('C', 'C · +SMC Bullish Engulf', 'Requires VWAP alignment + bullish 3m candle close.', true, true, false),
      evalProfile('D', 'D · UltrasonicOS 7-Agent Long', 'Full VWAP + SMC + Trailing Target & ₹30 charge discipline.', true, true, true),
    ];
  }

  getCurrentSnapshot(deltaStatus: DeltaStatus): DeskSnapshot {
    const strategy = this.journal.getStrategyConfig();
    const risk = this.journal.getRiskConfig();
    const riskState = this.journal.getRiskState();
    const realizedPnl = this.journal.getTotalRealizedPnl();
    const totalChargesPaid = this.journal.getTotalCharges();
    const allTimeClosedTrades = this.journal.getTotalTradeCount();
    const unrealizedPnl = round2(
      this.positions.reduce((acc, p) => acc + p.unrealizedPnl, 0),
    );
    const deployedCapital = round2(
      this.positions.reduce((acc, p) => acc + p.deployedInr, 0),
    );
    const availableCapital = Math.max(0, round2(riskState.carryForwardCapital - deployedCapital));

    // Daily Service Charge Summary (IST calendar day)
    const { istDate, startIsoUtc, endIsoUtc } = getIstDayWindowUtc();
    const dailyDb = this.journal.getDailyTradeChargeStats(startIsoUtc, endIsoUtc);
    const openPositionsCount = this.positions.length;
    const todayTotalTrades = dailyDb.closedTradesToday + openPositionsCount;
    const openEstChargesInr = openPositionsCount * ROUND_TRIP_CHARGES_INR;
    const dailyTotalChargesInr = round2(dailyDb.chargesToday + openEstChargesInr);

    // 5-Pair Autonomous Futures Scanner
    const marketScanner: MarketScanItem[] = PERP_SPECS.map((spec) => {
      const inst = this.snapshots[spec.id];
      const ev = evaluate_seven_agents(
        inst,
        strategy,
        risk,
        riskState,
        realizedPnl,
        this.positions,
        deltaStatus,
        this.snapshots,
      );
      const sizing = calculateFuturesLongSizing(
        inst,
        availableCapital,
        strategy.leverage,
        strategy.marginAllocPct,
      );
      return {
        instrumentId: spec.id,
        hasLiveData: inst.hasLiveData,
        regime: inst.regime.type,
        isConsolidating: inst.regime.isConsolidating,
        action: ev.action,
        convictionScore: ev.convictionScore,
        tradeable:
          deltaStatus.connected &&
          inst.hasLiveData &&
          !inst.regime.isConsolidating &&
          inst.regime.type !== 'TRENDING_DOWN' &&
          sizing.affordable,
        withinBudget: sizing.affordable,
        contractsFit: sizing.contracts,
        marginRequiredInr: sizing.contracts > 0 ? sizing.marginInr : null,
        reason: !deltaStatus.connected || !inst.hasLiveData
          ? 'Awaiting Delta Feed'
          : inst.regime.isConsolidating
            ? 'CHOP · Skip'
            : inst.regime.type === 'TRENDING_DOWN'
              ? 'Downtrend · Flat'
              : sizing.affordable
                ? `${sizing.contracts} cts @ ${sizing.leverage}x`
                : 'Insufficient Free Cap',
      };
    });

    const bestScan =
      [...marketScanner]
        .filter((s) => s.tradeable)
        .sort((a, b) => b.convictionScore - a.convictionScore)[0] ??
      [...marketScanner].sort((a, b) => b.convictionScore - a.convictionScore)[0];
    const bestInstrument: InstrumentId = bestScan?.instrumentId ?? this.activeInstrument;

    const activeInst = this.snapshots[this.activeInstrument];
    const evaluation = evaluate_seven_agents(
      activeInst,
      strategy,
      risk,
      riskState,
      realizedPnl,
      this.positions,
      deltaStatus,
      this.snapshots,
    );

    const netPnl = round2(realizedPnl + unrealizedPnl);
    const netPnlPct = round2((netPnl / Math.max(1, risk.startingCapital)) * 100);

    return {
      serverTimeIst: nowIstTime(),
      activeInstrument: this.activeInstrument,
      bestInstrument,
      marketScanner,
      delta: deltaStatus,
      usdInrRate: USD_INR_RATE,
      capital: {
        startingCapital: risk.startingCapital,
        carryForwardCapital: round2(riskState.carryForwardCapital),
        deployedCapital,
        availableCapital,
        realizedPnl: round2(realizedPnl),
        unrealizedPnl,
        totalChargesPaid: round2(totalChargesPaid),
        netPnl,
        netPnlPct,
      },
      serviceCharges: {
        istDate,
        perTradeRateInr: ROUND_TRIP_CHARGES_INR,
        todayClosedTrades: dailyDb.closedTradesToday,
        openPositionsCount,
        todayTotalTrades,
        dailyRealizedChargesInr: round2(dailyDb.chargesToday),
        openEstChargesInr,
        dailyTotalChargesInr,
        buyBrokerageInr: todayTotalTrades * BUY_BROKERAGE_INR,
        sellBrokerageInr: todayTotalTrades * SELL_BROKERAGE_INR,
        taxesInr: todayTotalTrades * TAX_CHARGES_INR,
        allTimeClosedTrades,
        allTimeChargesInr: round2(totalChargesPaid),
      },
      instruments: { ...this.snapshots },
      evaluation,
      positions: [...this.positions],
      recentTrades: this.journal.getRecentTrades(20),
      telemetry: this.journal.getTelemetry(28),
      strategy,
      risk,
      latestAlert: this.latestAlert,
    };
  }
}
