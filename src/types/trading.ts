export type InstrumentId = 'BTCUSD' | 'ETHUSD' | 'SOLUSD' | 'XRPUSD' | 'DOGEUSD';

export type ExchangeCode = 'DELTA';

export type CoreState = 'OFFLINE' | 'SCANNING' | 'BUY_LONG' | 'VETO';

export type MarketRegimeType =
  | 'OFFLINE'
  | 'TRENDING_UP'
  | 'TRENDING_DOWN'
  | 'SWEEP_REVERSAL'
  | 'CONSOLIDATING';

export type AgentStatus = 'OFFLINE' | 'NOMINAL' | 'ACTIVE' | 'CAUTION' | 'VETO';

export type AgentId =
  | 'scout'
  | 'cartographer'
  | 'hunter'
  | 'analyst'
  | 'guardian'
  | 'executioner'
  | 'chronicler';

export interface OrderBookLevel {
  price: number;
  size: number;
  depth: number;
}

export interface SmcCandle {
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
  tag: 'HH' | 'HL' | 'LH' | 'LL' | 'BOS' | 'CHoCH' | 'ENGULF' | 'BSL' | 'SSL' | null;
}

export interface InstrumentSnapshot {
  id: InstrumentId;
  name: string;
  exchange: ExchangeCode;
  contractType: 'PERP';
  sessionWindow: string;
  hasLiveData: boolean;
  lastTickAt: string | null;
  markPrice: number;
  spotPrice: number;
  open: number;
  high24h: number;
  low24h: number;
  changePct: number;
  vwap: number;
  sparkline: number[];
  perpBasis: number;
  perpBasisPct: number;
  fundingRatePct: number;
  contractValue: number;
  tickSize: number;
  priceDecimals: number;
  bestBid: number;
  bestAsk: number;
  bidSize: number;
  askSize: number;
  orderBook: {
    bids: OrderBookLevel[];
    asks: OrderBookLevel[];
  };
  momentum: {
    s5: number;
    s15: number;
    s60: number;
    basisAgreementPct: number;
    spotConfirmed: boolean;
  };
  orderFlow: {
    buyPct: number;
    sellPct: number;
    spreadBps: number;
    absorptionDetected: boolean;
    buyWallTrap: boolean;
    netDelta: number;
  };
  futuresProfile: {
    fundingRatePct: number;
    openInterestUsd: number;
    openInterestContracts: number;
    oiTrend: 'LONG_BUILDUP' | 'SHORT_COVERING' | 'SHORT_BUILDUP' | 'LONG_UNWINDING' | 'NEUTRAL';
    shortLiqZone: number;
    longLiqZone: number;
    longShortBiasPct: number;
  };
  smc: {
    tf3mStructure: 'HH/HL Bullish' | 'LH/LL Bearish' | 'Range Sweep' | 'Awaiting Feed';
    tf15mStructure: 'HTF Bullish BOS' | 'HTF Bearish BOS' | 'HTF CHoCH Shift' | 'Awaiting Feed';
    bos: boolean;
    choch: boolean;
    engulfing: 'BULLISH' | 'BEARISH' | 'NONE';
    bslSweep: boolean;
    sslSweep: boolean;
    deadCatBounceTrap: boolean;
    upperBsl: number;
    lowerSsl: number;
    candles3m: SmcCandle[];
    candles15m: SmcCandle[];
  };
  regime: {
    type: MarketRegimeType;
    label: string;
    isConsolidating: boolean;
    efficiencyRatio: number;
    rangeCompression: number;
  };
  confluenceScore: number;
  directionBias: 'LONG' | 'NEUTRAL';
}

export interface AgentEvaluation {
  id: AgentId;
  name: string;
  role: string;
  status: AgentStatus;
  confidencePct: number;
  summary: string;
  metricLabel: string;
  metricValue: string;
}

export interface FuturesSetupPick {
  symbol: string;
  instrumentId: InstrumentId;
  side: 'LONG';
  markPrice: number;
  leverage: number;
  contracts: number;
  notionalUsd: number;
  marginInr: number;
  liqPrice: number;
  fundingRatePct: number;
  scorePct: number;
  edge: string;
  affordable: boolean;
}

export interface LiquidityMap {
  upperBsl: number;
  lowerSsl: number;
  shortLiqResistance: number;
  longLiqSupport: number;
  vwap: number;
  markPrice: number;
  sweepZone: string;
}

export interface GuardianCheck {
  allowed: boolean;
  killSwitch: boolean;
  dailyLossUsedPct: number;
  dailyLossLimitInr: number;
  tradesToday: number;
  maxTradesPerDay: number;
  consecutiveLosses: number;
  maxConsecutiveLosses: number;
  cooldownRemainingSec: number;
  reason: string;
}

export interface SevenAgentResult {
  timestamp: string;
  instrumentId: InstrumentId;
  coreState: CoreState;
  action: 'BUY_LONG' | 'HOLD' | 'VETO';
  convictionScore: number;
  convictionPct: number;
  whyThisTrade: string;
  invalidationConditions: string[];
  confluenceDrivers: string[];
  agents: AgentEvaluation[];
  topFuturesSetups: FuturesSetupPick[];
  liquidityMap: LiquidityMap;
  guardianCheck: GuardianCheck;
  healthPct: number;
  healthChecks: { label: string; ok: boolean; value: string }[];
}

export interface PositionRecord {
  id: string;
  instrumentId: InstrumentId;
  symbol: string;
  side: 'LONG';
  qty: number;
  leverage: number;
  contractValue: number;
  deployedInr: number;
  notionalUsd: number;
  entryPrice: number;
  currentPrice: number;
  peakPrice: number;
  liqPrice: number;
  fixedSl: number;
  trailingSl: number;
  catastropheSl: number;
  targetPrice: number;
  openedAt: number;
  minHoldUntil: number;
  wickProtectUntil: number;
  grossUnrealizedPnl: number;
  estCharges: number;
  unrealizedPnl: number;
  mode: 'PAPER' | 'LIVE';
  convictionScore: number;
}

export interface TradeRecord {
  id: string;
  instrumentId: InstrumentId;
  symbol: string;
  side: 'LONG';
  qty: number;
  leverage: number;
  entryPrice: number;
  exitPrice: number;
  deployedInr: number;
  grossPnl: number;
  charges: number;
  pnl: number;
  pnlPct: number;
  exitReason: 'TARGET' | 'TRAILING_SL' | 'FIXED_SL' | 'CATASTROPHE_SL' | 'MANUAL' | 'KILL_SWITCH';
  openedAt: string;
  closedAt: string;
  mode: 'PAPER' | 'LIVE';
  convictionScore: number;
  notes: string;
}

export interface StrategyConfig {
  executionMode: 'PAPER' | 'LIVE';
  autoExecute: boolean;
  minConvictionScore: number;
  leverage: number;
  marginAllocPct: number;
  fixedSlPct: number;
  trailingSlPct: number;
  catastropheSlPct: number;
  wickProtectionSec: number;
  minScalpHoldSec: number;
  targetPct: number;
  blockDeadCatBounce: boolean;
}

export interface RiskConfig {
  startingCapital: number;
  dailyLossLimitInr: number;
  maxTradesPerDay: number;
  maxConsecutiveLosses: number;
  cooldownAfterLossSec: number;
  killSwitch: boolean;
}

export interface DeltaStatus {
  connected: boolean;
  apiOnline: boolean;
  authenticated: boolean;
  feedMode: 'DELTA_WS_LIVE' | 'DISCONNECTED';
  feedHealthPct: number;
  wsLatencyMs: number;
  baseUrl: string;
  wsUrl: string;
  accountLabel: string;
  lastError: string | null;
  lastTickAt: string | null;
}

export interface BacktestVariant {
  code: 'A' | 'B' | 'C' | 'D';
  name: string;
  description: string;
  trades: number;
  winRatePct: number;
  netPnlInr: number;
  profitFactor: number;
  maxDrawdownPct: number;
  sharpe: number;
}

export interface TelemetryEvent {
  id: string;
  time: string;
  agent: string;
  level: 'INFO' | 'SIGNAL' | 'WARN' | 'EXEC' | 'VETO';
  message: string;
}

export interface AlertEvent {
  id: string;
  type: 'ENTRY' | 'EXIT' | 'VETO' | 'TEST';
  title: string;
  body: string;
  pnl?: number;
  timestamp: string;
}

export interface MarketScanItem {
  instrumentId: InstrumentId;
  hasLiveData: boolean;
  regime: MarketRegimeType;
  isConsolidating: boolean;
  action: 'BUY_LONG' | 'HOLD' | 'VETO';
  convictionScore: number;
  tradeable: boolean;
  withinBudget: boolean;
  contractsFit: number;
  marginRequiredInr: number | null;
  reason: string;
}

export interface ServiceChargeSummary {
  istDate: string;
  perTradeRateInr: number;
  todayClosedTrades: number;
  openPositionsCount: number;
  todayTotalTrades: number;
  dailyRealizedChargesInr: number;
  openEstChargesInr: number;
  dailyTotalChargesInr: number;
  buyBrokerageInr: number;
  sellBrokerageInr: number;
  taxesInr: number;
  allTimeClosedTrades: number;
  allTimeChargesInr: number;
}

export interface DeskSnapshot {
  serverTimeIst: string;
  activeInstrument: InstrumentId;
  bestInstrument: InstrumentId;
  marketScanner: MarketScanItem[];
  delta: DeltaStatus;
  usdInrRate: number;
  capital: {
    startingCapital: number;
    carryForwardCapital: number;
    deployedCapital: number;
    availableCapital: number;
    realizedPnl: number;
    unrealizedPnl: number;
    totalChargesPaid: number;
    netPnl: number;
    netPnlPct: number;
  };
  serviceCharges: ServiceChargeSummary;
  instruments: Record<InstrumentId, InstrumentSnapshot>;
  evaluation: SevenAgentResult;
  positions: PositionRecord[];
  recentTrades: TradeRecord[];
  telemetry: TelemetryEvent[];
  strategy: StrategyConfig;
  risk: RiskConfig;
  latestAlert: AlertEvent | null;
}
