import fs from 'node:fs';
import path from 'node:path';
import initSqlJs, { type Database, type SqlJsStatic } from 'sql.js';
import type {
  RiskConfig,
  StrategyConfig,
  TelemetryEvent,
  TradeRecord,
} from '../src/types/trading.ts';

const CAPITAL_PROFILE_VERSION = '3000_DELTA_FUTURES_REAL_V3';

export const DEFAULT_STRATEGY: StrategyConfig = {
  executionMode: 'PAPER',
  autoExecute: false,
  minConvictionScore: 7.4,
  leverage: 10,
  marginAllocPct: 80,
  fixedSlPct: 12,
  trailingSlPct: 8,
  catastropheSlPct: 24,
  wickProtectionSec: 18,
  minScalpHoldSec: 180,
  targetPct: 22,
  blockDeadCatBounce: true,
};

export const DEFAULT_RISK: RiskConfig = {
  startingCapital: 3000,
  dailyLossLimitInr: 750,
  maxTradesPerDay: 10,
  maxConsecutiveLosses: 3,
  cooldownAfterLossSec: 120,
  killSwitch: false,
};

export interface PersistedRiskState {
  carryForwardCapital: number;
  tradesToday: number;
  consecutiveLosses: number;
  cooldownUntilMs: number;
}

export class UltrasonicJournalDb {
  private sql: SqlJsStatic | null = null;
  private db: Database | null = null;
  private dbFilePath: string;
  private ready = false;

  constructor(configuredPath?: string) {
    const baseDir = path.resolve(process.cwd(), 'data');
    if (!fs.existsSync(baseDir)) {
      fs.mkdirSync(baseDir, { recursive: true });
    }
    const candidate = configuredPath
      ? path.resolve(process.cwd(), configuredPath)
      : path.join(baseDir, 'ultrasonic_journal.sqlite');

    // Confine DB path strictly inside workspace directory
    const workspaceRoot = path.resolve(process.cwd());
    if (!candidate.startsWith(workspaceRoot + path.sep)) {
      this.dbFilePath = path.join(baseDir, 'ultrasonic_journal.sqlite');
    } else {
      const parentDir = path.dirname(candidate);
      if (!fs.existsSync(parentDir)) {
        fs.mkdirSync(parentDir, { recursive: true });
      }
      this.dbFilePath = candidate;
    }
  }

  async init(): Promise<void> {
    if (this.ready) return;
    this.sql = await initSqlJs();

    if (fs.existsSync(this.dbFilePath)) {
      const fileBuffer = fs.readFileSync(this.dbFilePath);
      this.db = new this.sql.Database(fileBuffer);
    } else {
      this.db = new this.sql.Database();
    }

    this.createSchema();
    this.migrateToRealFuturesProfileIfLegacy();
    this.ensureDefaults();
    this.persistToDisk();
    this.ready = true;
  }

  private getDb(): Database {
    if (!this.db) {
      throw new Error('UltrasonicJournalDb not initialized');
    }
    return this.db;
  }

  private createSchema(): void {
    const db = this.getDb();
    db.run(`
      CREATE TABLE IF NOT EXISTS trades (
        id TEXT PRIMARY KEY,
        instrument_id TEXT NOT NULL,
        symbol TEXT NOT NULL,
        side TEXT NOT NULL,
        qty INTEGER NOT NULL,
        leverage REAL NOT NULL DEFAULT 10,
        entry_price REAL NOT NULL,
        exit_price REAL NOT NULL,
        deployed_inr REAL NOT NULL DEFAULT 0,
        gross_pnl REAL NOT NULL DEFAULT 0,
        charges REAL NOT NULL DEFAULT 30,
        pnl REAL NOT NULL,
        pnl_pct REAL NOT NULL,
        exit_reason TEXT NOT NULL,
        opened_at TEXT NOT NULL,
        closed_at TEXT NOT NULL,
        mode TEXT NOT NULL,
        conviction_score REAL NOT NULL,
        notes TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS kv_store (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS telemetry_log (
        id TEXT PRIMARY KEY,
        time TEXT NOT NULL,
        agent TEXT NOT NULL,
        level TEXT NOT NULL,
        message TEXT NOT NULL
      );
    `);

    const colInfo = db.exec('PRAGMA table_info(trades)');
    const existingCols = new Set(
      (colInfo[0]?.values ?? []).map((row) => String(row[1])),
    );
    if (!existingCols.has('gross_pnl')) {
      db.run('ALTER TABLE trades ADD COLUMN gross_pnl REAL NOT NULL DEFAULT 0');
    }
    if (!existingCols.has('charges')) {
      db.run('ALTER TABLE trades ADD COLUMN charges REAL NOT NULL DEFAULT 30');
    }
    if (!existingCols.has('deployed_inr')) {
      db.run('ALTER TABLE trades ADD COLUMN deployed_inr REAL NOT NULL DEFAULT 0');
    }
    if (!existingCols.has('leverage')) {
      db.run('ALTER TABLE trades ADD COLUMN leverage REAL NOT NULL DEFAULT 10');
    }
  }

  /**
   * One-time clean migration from legacy simulated/options profiles to Real Delta Futures BUY-ONLY profile.
   * Purges all previously seeded or simulated option trades so the ledger contains zero fake entries.
   */
  private migrateToRealFuturesProfileIfLegacy(): void {
    const db = this.getDb();
    const version = this.getJson<string>('capital_profile_version');
    if (version === CAPITAL_PROFILE_VERSION) return;

    db.run('DELETE FROM trades');
    db.run('DELETE FROM telemetry_log');

    this.setJson('strategy_config', { ...DEFAULT_STRATEGY });
    this.setJson('risk_config', { ...DEFAULT_RISK });
    this.setJson('risk_state', {
      carryForwardCapital: DEFAULT_RISK.startingCapital,
      tradesToday: 0,
      consecutiveLosses: 0,
      cooldownUntilMs: 0,
    } satisfies PersistedRiskState);
    this.setJson('capital_profile_version', CAPITAL_PROFILE_VERSION);
  }

  private ensureDefaults(): void {
    if (!this.getJson<StrategyConfig>('strategy_config')) {
      this.setJson('strategy_config', { ...DEFAULT_STRATEGY });
    }
    if (!this.getJson<RiskConfig>('risk_config')) {
      this.setJson('risk_config', { ...DEFAULT_RISK });
    }
    if (!this.getJson<PersistedRiskState>('risk_state')) {
      const risk = this.getRiskConfig();
      const realized = this.getTotalRealizedPnl();
      this.setJson('risk_state', {
        carryForwardCapital: risk.startingCapital + realized,
        tradesToday: 0,
        consecutiveLosses: 0,
        cooldownUntilMs: 0,
      } satisfies PersistedRiskState);
    }
  }

  private insertTradeInternal(t: TradeRecord): void {
    const db = this.getDb();
    const stmt = db.prepare(`
      INSERT OR REPLACE INTO trades (
        id, instrument_id, symbol, side, qty, leverage,
        entry_price, exit_price, deployed_inr, gross_pnl, charges, pnl, pnl_pct, exit_reason,
        opened_at, closed_at, mode, conviction_score, notes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    try {
      stmt.run([
        t.id,
        t.instrumentId,
        t.symbol,
        'LONG',
        t.qty,
        t.leverage,
        t.entryPrice,
        t.exitPrice,
        t.deployedInr,
        t.grossPnl,
        t.charges,
        t.pnl,
        t.pnlPct,
        t.exitReason,
        t.openedAt,
        t.closedAt,
        t.mode,
        t.convictionScore,
        t.notes,
      ]);
    } finally {
      stmt.free();
    }
  }

  recordTrade(t: TradeRecord): void {
    this.insertTradeInternal(t);
    this.persistToDisk();
  }

  getRecentTrades(limit = 20): TradeRecord[] {
    const db = this.getDb();
    const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
    const stmt = db.prepare(`
      SELECT id, instrument_id, symbol, side, qty, leverage,
             entry_price, exit_price, deployed_inr, gross_pnl, charges, pnl, pnl_pct, exit_reason,
             opened_at, closed_at, mode, conviction_score, notes
      FROM trades
      ORDER BY closed_at DESC
      LIMIT ?
    `);
    const rows: TradeRecord[] = [];
    try {
      stmt.bind([safeLimit]);
      while (stmt.step()) {
        const r = stmt.getAsObject();
        const charges = Number(r.charges ?? 30);
        const pnl = Number(r.pnl);
        const grossPnl = Number(r.gross_pnl ?? pnl + charges);
        rows.push({
          id: String(r.id),
          instrumentId: String(r.instrument_id) as TradeRecord['instrumentId'],
          symbol: String(r.symbol),
          side: 'LONG',
          qty: Number(r.qty),
          leverage: Number(r.leverage ?? 10),
          entryPrice: Number(r.entry_price),
          exitPrice: Number(r.exit_price),
          deployedInr: Number(r.deployed_inr ?? 0),
          grossPnl,
          charges,
          pnl,
          pnlPct: Number(r.pnl_pct),
          exitReason: String(r.exit_reason) as TradeRecord['exitReason'],
          openedAt: String(r.opened_at),
          closedAt: String(r.closed_at),
          mode: String(r.mode) as 'PAPER' | 'LIVE',
          convictionScore: Number(r.conviction_score),
          notes: String(r.notes),
        });
      }
    } finally {
      stmt.free();
    }
    return rows;
  }

  getTotalRealizedPnl(): number {
    const db = this.getDb();
    const res = db.exec('SELECT COALESCE(SUM(pnl), 0) FROM trades');
    return Number(res[0]?.values?.[0]?.[0] ?? 0);
  }

  getTotalCharges(): number {
    const db = this.getDb();
    const res = db.exec('SELECT COALESCE(SUM(charges), 0) FROM trades');
    return Number(res[0]?.values?.[0]?.[0] ?? 0);
  }

  getTotalTradeCount(): number {
    const db = this.getDb();
    const res = db.exec('SELECT COUNT(*) FROM trades');
    return Number(res[0]?.values?.[0]?.[0] ?? 0);
  }

  getDailyTradeChargeStats(startIsoUtc: string, endIsoUtc: string): {
    closedTradesToday: number;
    chargesToday: number;
  } {
    const db = this.getDb();
    const stmt = db.prepare(`
      SELECT COUNT(*) as cnt, COALESCE(SUM(charges), 0) as total_charges
      FROM trades
      WHERE closed_at >= ? AND closed_at < ?
    `);
    try {
      stmt.bind([startIsoUtc, endIsoUtc]);
      if (stmt.step()) {
        const row = stmt.getAsObject();
        return {
          closedTradesToday: Number(row.cnt ?? 0),
          chargesToday: Number(row.total_charges ?? 0),
        };
      }
      return { closedTradesToday: 0, chargesToday: 0 };
    } finally {
      stmt.free();
    }
  }

  appendTelemetry(ev: TelemetryEvent): void {
    const db = this.getDb();
    const stmt = db.prepare(`
      INSERT OR REPLACE INTO telemetry_log (id, time, agent, level, message)
      VALUES (?, ?, ?, ?, ?)
    `);
    try {
      stmt.run([ev.id, ev.time, ev.agent, ev.level, ev.message]);
    } finally {
      stmt.free();
    }
    db.run(`
      DELETE FROM telemetry_log
      WHERE id NOT IN (SELECT id FROM telemetry_log ORDER BY rowid DESC LIMIT 120)
    `);
  }

  getTelemetry(limit = 28): TelemetryEvent[] {
    const db = this.getDb();
    const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
    const stmt = db.prepare(`
      SELECT id, time, agent, level, message
      FROM telemetry_log
      ORDER BY rowid DESC
      LIMIT ?
    `);
    const out: TelemetryEvent[] = [];
    try {
      stmt.bind([safeLimit]);
      while (stmt.step()) {
        const r = stmt.getAsObject();
        out.push({
          id: String(r.id),
          time: String(r.time),
          agent: String(r.agent),
          level: String(r.level) as TelemetryEvent['level'],
          message: String(r.message),
        });
      }
    } finally {
      stmt.free();
    }
    return out;
  }

  getStrategyConfig(): StrategyConfig {
    const saved = this.getJson<Partial<StrategyConfig>>('strategy_config');
    return {
      ...DEFAULT_STRATEGY,
      ...(saved ?? {}),
    };
  }

  saveStrategyConfig(cfg: StrategyConfig): void {
    this.setJson('strategy_config', cfg);
    this.persistToDisk();
  }

  getRiskConfig(): RiskConfig {
    const saved = this.getJson<Partial<RiskConfig>>('risk_config');
    return {
      ...DEFAULT_RISK,
      ...(saved ?? {}),
    };
  }

  saveRiskConfig(cfg: RiskConfig): void {
    this.setJson('risk_config', cfg);
    this.persistToDisk();
  }

  getRiskState(): PersistedRiskState {
    const risk = this.getRiskConfig();
    const realized = this.getTotalRealizedPnl();
    return (
      this.getJson<PersistedRiskState>('risk_state') ?? {
        carryForwardCapital: risk.startingCapital + realized,
        tradesToday: 0,
        consecutiveLosses: 0,
        cooldownUntilMs: 0,
      }
    );
  }

  saveRiskState(state: PersistedRiskState): void {
    this.setJson('risk_state', state);
    this.persistToDisk();
  }

  private getJson<T>(key: string): T | null {
    const db = this.getDb();
    const stmt = db.prepare('SELECT value FROM kv_store WHERE key = ?');
    try {
      stmt.bind([key]);
      if (stmt.step()) {
        const r = stmt.getAsObject();
        return JSON.parse(String(r.value)) as T;
      }
      return null;
    } finally {
      stmt.free();
    }
  }

  private setJson(key: string, val: unknown): void {
    const db = this.getDb();
    const stmt = db.prepare(`
      INSERT OR REPLACE INTO kv_store (key, value, updated_at)
      VALUES (?, ?, ?)
    `);
    try {
      stmt.run([key, JSON.stringify(val), new Date().toISOString()]);
    } finally {
      stmt.free();
    }
  }

  persistToDisk(): void {
    if (!this.db) return;
    try {
      const data = this.db.export();
      fs.writeFileSync(this.dbFilePath, Buffer.from(data));
    } catch {
      // Keep running in-memory if disk write fails transiently
    }
  }
}
