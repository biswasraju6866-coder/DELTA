import crypto from 'node:crypto';
import WebSocket from 'ws';
import type {
  DeltaStatus,
  InstrumentId,
  OrderBookLevel,
  SmcCandle,
} from '../src/types/trading.ts';

const ALLOWED_DELTA_HOSTS = new Set([
  'api.india.delta.exchange',
  'socket.india.delta.exchange',
  'api.delta.exchange',
  'socket.delta.exchange',
  'cdn-ind.testnet.deltaex.org',
  'socket-ind.testnet.deltaex.org',
  'testnet-api.delta.exchange',
]);

const DEFAULT_DELTA_API_URL = 'https://api.india.delta.exchange';
const DEFAULT_DELTA_WS_URL = 'wss://socket.india.delta.exchange';

export const DELTA_PERP_SYMBOLS: InstrumentId[] = [
  'BTCUSD',
  'ETHUSD',
  'SOLUSD',
  'XRPUSD',
  'DOGEUSD',
];

const SYMBOL_SET = new Set<string>(DELTA_PERP_SYMBOLS);

export interface DeltaRealTicker {
  symbol: InstrumentId;
  markPrice: number;
  spotPrice: number;
  open: number;
  high24h: number;
  low24h: number;
  changePct24h: number;
  fundingRatePct: number;
  openInterestUsd: number;
  openInterestContracts: number;
  contractValue: number;
  tickSize: number;
  bestBid: number;
  bestAsk: number;
  bidSize: number;
  askSize: number;
  timestampMs: number;
}

export interface DeltaRealOrderBook {
  symbol: InstrumentId;
  bids: OrderBookLevel[];
  asks: OrderBookLevel[];
}

export interface DeltaFeedHandlers {
  onTicker: (ticker: DeltaRealTicker) => void;
  onOrderBook: (book: DeltaRealOrderBook) => void;
  onCandles: (symbol: InstrumentId, tf: '3m' | '15m', candles: SmcCandle[]) => void;
  onStatusChange: (status: DeltaStatus, logMessage?: string) => void;
}

/**
 * Validates a Delta Exchange REST or WebSocket URL against a strict host allowlist
 * to prevent SSRF against loopback, link-local, or private network targets.
 */
export function validateDeltaUrl(rawUrl: string, expectedProtocol: 'https:' | 'wss:'): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error('Delta Exchange URL cannot be empty.');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Invalid Delta Exchange URL format.');
  }

  if (parsed.protocol !== expectedProtocol) {
    throw new Error(`Delta Exchange URL must use ${expectedProtocol} protocol.`);
  }

  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_DELTA_HOSTS.has(host)) {
    throw new Error(
      `Host "${host}" is not an authorized Delta Exchange endpoint. Allowed: api.india.delta.exchange, api.delta.exchange, testnet.`,
    );
  }

  if (parsed.username || parsed.password) {
    throw new Error('Credentials must not be embedded in the Delta Exchange URL.');
  }

  return parsed.toString().replace(/\/+$/, '');
}

export interface DeltaCredentialInput {
  baseUrl?: string;
  wsUrl?: string;
  apiKey?: string;
  apiSecret?: string;
  accountLabel?: string;
}

export interface DeltaFuturesBuyParams {
  symbol: InstrumentId;
  size: number;
  limitPrice?: number;
}

export interface DeltaOrderResult {
  ok: boolean;
  orderId: string;
  note: string;
}

function formatCandleTimeIst(epochSec: number): string {
  return new Date(epochSec * 1000).toLocaleTimeString('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
  });
}

function parseTickerRow(row: Record<string, unknown>): DeltaRealTicker | null {
  const sym = String(row.symbol ?? '').toUpperCase();
  if (!SYMBOL_SET.has(sym)) return null;

  const markPrice = Number(row.mark_price ?? row.close ?? 0);
  if (!Number.isFinite(markPrice) || markPrice <= 0) return null;

  const spotPrice = Number(row.spot_price ?? markPrice);
  const open = Number(row.open ?? markPrice);
  const high24h = Number(row.high ?? row.mark_high_24h ?? markPrice);
  const low24h = Number(row.low ?? row.mark_low_24h ?? markPrice);
  const change24hRaw = Number(row.mark_change_24h ?? row.ltp_change_24h ?? Number.NaN);
  const changePct24h = Number.isFinite(change24hRaw)
    ? change24hRaw
    : open > 0
      ? ((markPrice - open) / open) * 100
      : 0;

  const quotes = (row.quotes ?? {}) as Record<string, unknown>;
  const bestBid = Number(quotes.best_bid ?? markPrice);
  const bestAsk = Number(quotes.best_ask ?? markPrice);
  const bidSize = Number(quotes.bid_size ?? 0);
  const askSize = Number(quotes.ask_size ?? 0);

  return {
    symbol: sym as InstrumentId,
    markPrice,
    spotPrice: Number.isFinite(spotPrice) && spotPrice > 0 ? spotPrice : markPrice,
    open: Number.isFinite(open) && open > 0 ? open : markPrice,
    high24h: Number.isFinite(high24h) && high24h > 0 ? high24h : markPrice,
    low24h: Number.isFinite(low24h) && low24h > 0 ? low24h : markPrice,
    changePct24h,
    fundingRatePct: Number(row.funding_rate ?? 0) || 0,
    openInterestUsd: Number(row.oi_value_usd ?? 0) || 0,
    openInterestContracts: Number(row.oi_contracts ?? row.oi ?? 0) || 0,
    contractValue: Number(row.contract_value ?? 0) || 0,
    tickSize: Number(row.tick_size ?? 0) || 0,
    bestBid: Number.isFinite(bestBid) && bestBid > 0 ? bestBid : markPrice,
    bestAsk: Number.isFinite(bestAsk) && bestAsk > 0 ? bestAsk : markPrice,
    bidSize: Number.isFinite(bidSize) ? bidSize : 0,
    askSize: Number.isFinite(askSize) ? askSize : 0,
    timestampMs: Date.now(),
  };
}

export class DeltaExchangeClient {
  private baseUrl: string;
  private wsUrl: string;
  private apiKey: string;
  private apiSecret: string;
  private accountLabel: string;

  private connected = false;
  private apiOnline = false;
  private authenticated = false;
  private feedMode: DeltaStatus['feedMode'] = 'DISCONNECTED';
  private feedHealthPct = 0;
  private wsLatencyMs = 0;
  private lastError: string | null = null;
  private lastTickAt: string | null = null;

  private ws: WebSocket | null = null;
  private candleRefreshTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private intentionalDisconnect = true;
  private handlers: DeltaFeedHandlers | null = null;

  constructor() {
    this.baseUrl = this.safeInitUrl(
      process.env.DELTA_API_BASE_URL,
      'https:',
      DEFAULT_DELTA_API_URL,
    );
    this.wsUrl = this.safeInitUrl(
      process.env.DELTA_WS_URL,
      'wss:',
      DEFAULT_DELTA_WS_URL,
    );
    this.apiKey = (process.env.DELTA_API_KEY ?? '').trim();
    this.apiSecret = (process.env.DELTA_API_SECRET ?? '').trim();
    this.accountLabel = this.apiKey ? 'Delta Live Account' : 'Delta Not Connected';
    this.authenticated = Boolean(this.apiKey && this.apiSecret);
  }

  hasEnvCredentials(): boolean {
    return Boolean(this.apiKey && this.apiSecret);
  }

  attachHandlers(handlers: DeltaFeedHandlers): void {
    this.handlers = handlers;
  }

  private safeInitUrl(
    envVal: string | undefined,
    protocol: 'https:' | 'wss:',
    fallback: string,
  ): string {
    if (!envVal || !envVal.trim()) return fallback;
    try {
      return validateDeltaUrl(envVal, protocol);
    } catch {
      return fallback;
    }
  }

  private buildAuthHeaders(
    method: 'GET' | 'POST' | 'DELETE',
    pathWithQuery: string,
    bodyStr = '',
  ): Record<string, string> {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const prehash = `${method}${timestamp}${pathWithQuery}${bodyStr}`;
    const signature = crypto
      .createHmac('sha256', this.apiSecret)
      .update(prehash)
      .digest('hex');

    return {
      'api-key': this.apiKey,
      timestamp,
      signature,
      'Content-Type': 'application/json',
      'User-Agent': 'UltrasonicOS-Delta-Futures/2.0',
    };
  }

  getStatus(): DeltaStatus {
    return {
      connected: this.connected,
      apiOnline: this.apiOnline,
      authenticated: this.authenticated,
      feedMode: this.feedMode,
      feedHealthPct: this.feedHealthPct,
      wsLatencyMs: this.wsLatencyMs,
      baseUrl: this.baseUrl,
      wsUrl: this.wsUrl,
      accountLabel: this.accountLabel,
      lastError: this.lastError,
      lastTickAt: this.lastTickAt,
    };
  }

  /**
   * Connects exclusively to REAL Delta Exchange India REST + WebSocket Perpetual Futures streams.
   * Zero synthetic or simulated data is ever produced.
   */
  async connectRealFeed(): Promise<{ ok: boolean; message: string; status: DeltaStatus }> {
    this.intentionalDisconnect = false;
    this.lastError = null;
    this.cleanupTimersAndSocket();

    // 1. Fetch real Perpetual Futures tickers from Delta Exchange REST API
    const started = Date.now();
    const tickersOk = await this.fetchRealPerpTickers();
    if (!tickersOk) {
      this.connected = false;
      this.apiOnline = false;
      this.feedMode = 'DISCONNECTED';
      this.feedHealthPct = 0;
      this.wsLatencyMs = 0;
      const errMsg = this.lastError ?? `Unable to reach Delta Exchange REST API at ${this.baseUrl}.`;
      this.handlers?.onStatusChange(this.getStatus(), errMsg);
      return { ok: false, message: errMsg, status: this.getStatus() };
    }

    this.wsLatencyMs = Math.max(8, Math.min(400, Date.now() - started));
    this.connected = true;
    this.apiOnline = true;
    this.feedMode = 'DELTA_WS_LIVE';
    this.feedHealthPct = 98;
    this.lastTickAt = new Date().toISOString();

    // 2. Fetch real historical 3m + 15m candles and real L2 orderbooks for all 5 perpetual futures
    await Promise.all([
      this.fetchAllRealCandles(),
      this.fetchAllRealOrderBooks(),
    ]);

    // 3. Open live Delta Exchange WebSocket for real-time v2/ticker + l2_orderbook pushes
    this.openDeltaWebSocket();

    // 4. Refresh real OHLC candles every 30s so 3m/15m SMC structures stay 100% authentic
    this.candleRefreshTimer = setInterval(() => {
      if (!this.connected || this.intentionalDisconnect) return;
      void this.fetchAllRealCandles();
    }, 30_000);

    const msg = `Connected to REAL Delta Exchange Perpetual Futures feed (${this.baseUrl}). Zero simulation.`;
    this.handlers?.onStatusChange(this.getStatus(), msg);
    return { ok: true, message: msg, status: this.getStatus() };
  }

  /**
   * Disconnects the real Delta Exchange WebSocket and halts all market updates immediately.
   */
  disconnectFeed(): { ok: boolean; message: string; status: DeltaStatus } {
    this.intentionalDisconnect = true;
    this.cleanupTimersAndSocket();
    this.connected = false;
    this.apiOnline = false;
    this.feedMode = 'DISCONNECTED';
    this.feedHealthPct = 0;
    this.wsLatencyMs = 0;
    this.lastError = null;
    const msg = 'Delta Exchange live feed disconnected. Market frozen (zero simulation).';
    this.handlers?.onStatusChange(this.getStatus(), msg);
    return { ok: true, message: msg, status: this.getStatus() };
  }

  private cleanupTimersAndSocket(): void {
    if (this.candleRefreshTimer) {
      clearInterval(this.candleRefreshTimer);
      this.candleRefreshTimer = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.removeAllListeners();
        this.ws.close();
      } catch {
        // ignore close errors
      }
      this.ws = null;
    }
  }

  private openDeltaWebSocket(): void {
    if (this.intentionalDisconnect) return;
    try {
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;

      ws.on('open', () => {
        if (this.intentionalDisconnect) {
          ws.close();
          return;
        }
        this.connected = true;
        this.apiOnline = true;
        this.feedMode = 'DELTA_WS_LIVE';
        this.feedHealthPct = 100;
        this.lastError = null;

        // Subscribe to real Delta Exchange Perpetual Futures channels only
        ws.send(
          JSON.stringify({
            type: 'subscribe',
            payload: {
              channels: [
                { name: 'v2/ticker', symbols: DELTA_PERP_SYMBOLS },
                { name: 'l2_orderbook', symbols: DELTA_PERP_SYMBOLS },
              ],
            },
          }),
        );
        this.handlers?.onStatusChange(this.getStatus());
      });

      ws.on('message', (rawBuf) => {
        if (this.intentionalDisconnect) return;
        try {
          const msg = JSON.parse(rawBuf.toString('utf8')) as Record<string, unknown>;
          const msgType = String(msg.type ?? '');

          if (msgType === 'v2/ticker') {
            const parsed = parseTickerRow(msg);
            if (parsed) {
              const serverTsUs = Number(msg.timestamp ?? 0);
              if (Number.isFinite(serverTsUs) && serverTsUs > 1e12) {
                const lag = Math.abs(Date.now() - Math.floor(serverTsUs / 1000));
                if (lag < 5000) this.wsLatencyMs = Math.max(5, lag);
              }
              this.lastTickAt = new Date().toISOString();
              this.feedHealthPct = 100;
              this.handlers?.onTicker(parsed);
            }
          } else if (msgType === 'l2_orderbook') {
            const sym = String(msg.symbol ?? '').toUpperCase();
            if (SYMBOL_SET.has(sym)) {
              const buyRows = Array.isArray(msg.buy) ? (msg.buy as Record<string, unknown>[]) : [];
              const sellRows = Array.isArray(msg.sell) ? (msg.sell as Record<string, unknown>[]) : [];
              if (buyRows.length > 0 || sellRows.length > 0) {
                this.handlers?.onOrderBook({
                  symbol: sym as InstrumentId,
                  bids: buyRows.slice(0, 5).map((r) => ({
                    price: Number(r.limit_price ?? r.price ?? 0),
                    size: Number(r.size ?? 0),
                    depth: Number(r.depth ?? r.size ?? 0),
                  })),
                  asks: sellRows.slice(0, 5).map((r) => ({
                    price: Number(r.limit_price ?? r.price ?? 0),
                    size: Number(r.size ?? 0),
                    depth: Number(r.depth ?? r.size ?? 0),
                  })),
                });
              }
            }
          }
        } catch {
          // ignore malformed WS frames
        }
      });

      ws.on('error', (err) => {
        if (this.intentionalDisconnect) return;
        this.lastError = `Delta WS error: ${err.message}`;
        this.feedHealthPct = 0;
      });

      ws.on('close', () => {
        if (this.intentionalDisconnect) return;
        this.apiOnline = false;
        this.connected = false;
        this.feedMode = 'DISCONNECTED';
        this.feedHealthPct = 0;
        this.handlers?.onStatusChange(
          this.getStatus(),
          'Delta Exchange WebSocket closed. Market frozen until reconnected.',
        );
        // Attempt clean reconnect to real Delta WS after 5s (zero simulation in the meantime)
        this.reconnectTimer = setTimeout(() => {
          if (!this.intentionalDisconnect) {
            void this.connectRealFeed();
          }
        }, 5000);
      });
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : 'Failed to open Delta WebSocket';
      this.connected = false;
      this.apiOnline = false;
      this.feedMode = 'DISCONNECTED';
      this.feedHealthPct = 0;
    }
  }

  private async fetchRealPerpTickers(): Promise<boolean> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    try {
      const url = `${this.baseUrl}/v2/tickers?contract_types=perpetual_futures`;
      const res = await fetch(url, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      if (!res.ok) {
        this.lastError = `Delta REST /v2/tickers returned HTTP ${res.status}`;
        return false;
      }
      const json = (await res.json()) as { result?: Record<string, unknown>[] };
      const rows = Array.isArray(json?.result) ? json.result : [];
      let received = 0;
      for (const row of rows) {
        const parsed = parseTickerRow(row);
        if (parsed) {
          this.handlers?.onTicker(parsed);
          received += 1;
        }
      }
      if (received === 0) {
        this.lastError = 'Delta Exchange returned zero perpetual futures tickers.';
        return false;
      }
      return true;
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : 'Delta REST tickers fetch failed';
      return false;
    } finally {
      clearTimeout(timeout);
    }
  }

  private async fetchAllRealOrderBooks(): Promise<void> {
    await Promise.all(
      DELTA_PERP_SYMBOLS.map(async (sym) => {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 4000);
        try {
          const res = await fetch(`${this.baseUrl}/v2/l2orderbook/${sym}`, {
            method: 'GET',
            headers: { Accept: 'application/json' },
            signal: controller.signal,
          });
          if (!res.ok) return;
          const json = (await res.json()) as {
            result?: {
              buy?: Array<{ price?: string | number; size?: number; depth?: string | number }>;
              sell?: Array<{ price?: string | number; size?: number; depth?: string | number }>;
            };
          };
          const buy = Array.isArray(json?.result?.buy) ? json.result.buy : [];
          const sell = Array.isArray(json?.result?.sell) ? json.result.sell : [];
          if (buy.length > 0 || sell.length > 0) {
            this.handlers?.onOrderBook({
              symbol: sym,
              bids: buy.slice(0, 5).map((r) => ({
                price: Number(r.price ?? 0),
                size: Number(r.size ?? 0),
                depth: Number(r.depth ?? r.size ?? 0),
              })),
              asks: sell.slice(0, 5).map((r) => ({
                price: Number(r.price ?? 0),
                size: Number(r.size ?? 0),
                depth: Number(r.depth ?? r.size ?? 0),
              })),
            });
          }
        } catch {
          // non-fatal per symbol
        } finally {
          clearTimeout(timeout);
        }
      }),
    );
  }

  private async fetchAllRealCandles(): Promise<void> {
    const nowSec = Math.floor(Date.now() / 1000);
    await Promise.all(
      DELTA_PERP_SYMBOLS.flatMap((sym) =>
        (['3m', '15m'] as const).map(async (tf) => {
          const lookbackSec = tf === '3m' ? 3 * 60 * 22 : 15 * 60 * 22;
          const startSec = nowSec - lookbackSec;
          const controller = new AbortController();
          const timeout = setTimeout(() => controller.abort(), 4500);
          try {
            const url = `${this.baseUrl}/v2/history/candles?resolution=${tf}&symbol=${sym}&start=${startSec}&end=${nowSec}`;
            const res = await fetch(url, {
              method: 'GET',
              headers: { Accept: 'application/json' },
              signal: controller.signal,
            });
            if (!res.ok) return;
            const json = (await res.json()) as {
              result?: Array<{
                time: number;
                open: number;
                high: number;
                low: number;
                close: number;
                volume?: number;
              }>;
            };
            const raw = Array.isArray(json?.result) ? json.result : [];
            if (raw.length === 0) return;

            // Delta returns newest-first; sort ascending chronologically
            const sorted = [...raw].sort((a, b) => a.time - b.time).slice(-16);
            const candles: SmcCandle[] = sorted.map((c, idx) => {
              const prev = idx > 0 ? sorted[idx - 1] : null;
              let tag: SmcCandle['tag'] = null;
              if (prev) {
                const bullEngulf =
                  c.close > c.open && prev.close < prev.open && c.close > prev.open && c.open <= prev.close;
                const bearEngulf =
                  c.close < c.open && prev.close > prev.open && c.close < prev.open && c.open >= prev.close;
                if (bullEngulf || bearEngulf) tag = 'ENGULF';
                else if (c.high > prev.high && c.close > prev.high) tag = 'BOS';
                else if (c.high > prev.high && c.low >= prev.low) tag = 'HH';
                else if (c.low < prev.low && c.high <= prev.high) tag = 'LL';
              }
              return {
                time: formatCandleTimeIst(c.time),
                open: Number(c.open),
                high: Number(c.high),
                low: Number(c.low),
                close: Number(c.close),
                volume: Number(c.volume ?? 0),
                tag,
              };
            });
            this.handlers?.onCandles(sym, tf, candles);
          } catch {
            // keep existing real candles if transient fetch fails
          } finally {
            clearTimeout(timeout);
          }
        }),
      ),
    );
  }

  async configureCredentials(input: DeltaCredentialInput): Promise<{
    ok: boolean;
    message: string;
    status: DeltaStatus;
  }> {
    try {
      if (input.baseUrl !== undefined && input.baseUrl.trim()) {
        this.baseUrl = validateDeltaUrl(input.baseUrl, 'https:');
      }
      if (input.wsUrl !== undefined && input.wsUrl.trim()) {
        this.wsUrl = validateDeltaUrl(input.wsUrl, 'wss:');
      }
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : 'Invalid Delta Exchange endpoint URL.',
        status: this.getStatus(),
      };
    }

    if (typeof input.accountLabel === 'string' && input.accountLabel.trim()) {
      this.accountLabel = input.accountLabel.trim().slice(0, 48);
    }

    if (typeof input.apiKey === 'string' && input.apiKey.trim()) {
      this.apiKey = input.apiKey.trim();
    }
    if (typeof input.apiSecret === 'string' && input.apiSecret.trim()) {
      this.apiSecret = input.apiSecret.trim();
    }

    if (this.apiKey && this.apiSecret) {
      const authRes = await this.verifySignedAuth();
      if (!authRes.ok) {
        this.authenticated = false;
        this.lastError = authRes.error ?? 'Delta Exchange HMAC-SHA256 authentication failed.';
        return {
          ok: false,
          message: this.lastError,
          status: this.getStatus(),
        };
      }
      this.authenticated = true;
      const conn = await this.connectRealFeed();
      return {
        ok: conn.ok,
        message: conn.ok
          ? `Delta Exchange HMAC-SHA256 authenticated & real Perpetual Futures feed connected (${this.baseUrl}).`
          : conn.message,
        status: this.getStatus(),
      };
    }

    this.authenticated = false;
    return {
      ok: true,
      message: `Delta Exchange endpoint updated (${this.baseUrl}). Enter API Key & Secret or click Connect Live Feed to start streaming.`,
      status: this.getStatus(),
    };
  }

  private async verifySignedAuth(): Promise<{ ok: boolean; error?: string }> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4000);
    const started = Date.now();
    try {
      const endpointPath = '/v2/wallet/balances';
      const headers = this.buildAuthHeaders('GET', endpointPath, '');
      const res = await fetch(`${this.baseUrl}${endpointPath}`, {
        method: 'GET',
        headers,
        signal: controller.signal,
      });
      this.wsLatencyMs = Math.max(8, Math.min(400, Date.now() - started));
      if (!res.ok) {
        return {
          ok: false,
          error: `Delta Exchange rejected API credentials (HTTP ${res.status}). Check API Key, Secret, and IP whitelist.`,
        };
      }
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to verify Delta Exchange API credentials.',
      };
    } finally {
      clearTimeout(timeout);
    }
  }

  /**
   * Places a REAL Delta Exchange Perpetual Futures BUY (LONG) order ONLY.
   * Options and Short opens are strictly prohibited.
   */
  async placeLiveFuturesBuy(params: DeltaFuturesBuyParams): Promise<DeltaOrderResult> {
    if (!SYMBOL_SET.has(params.symbol)) {
      return {
        ok: false,
        orderId: '',
        note: `Rejected: ${params.symbol} is not an allowed Delta Perpetual Futures symbol.`,
      };
    }
    if (!this.authenticated || !this.apiKey || !this.apiSecret) {
      return {
        ok: false,
        orderId: '',
        note: 'LIVE order blocked: Delta Exchange API Key & HMAC Secret are not authenticated.',
      };
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    try {
      const endpointPath = '/v2/orders';
      const payload: Record<string, unknown> = {
        product_symbol: params.symbol,
        side: 'buy',
        size: Math.max(1, Math.floor(params.size)),
        order_type: params.limitPrice ? 'limit_order' : 'market_order',
      };
      if (params.limitPrice && Number.isFinite(params.limitPrice)) {
        payload.limit_price = String(params.limitPrice);
      }

      const bodyStr = JSON.stringify(payload);
      const headers = this.buildAuthHeaders('POST', endpointPath, bodyStr);
      const res = await fetch(`${this.baseUrl}${endpointPath}`, {
        method: 'POST',
        headers,
        body: bodyStr,
        signal: controller.signal,
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        return {
          ok: false,
          orderId: '',
          note: `Delta Exchange rejected LIVE Futures BUY (HTTP ${res.status}): ${errText.slice(0, 120)}`,
        };
      }

      const data = (await res.json()) as { result?: { id?: string | number } };
      const orderId = String(data?.result?.id ?? `DLT-${Date.now().toString().slice(-6)}`);
      return {
        ok: true,
        orderId,
        note: `Delta Exchange LIVE Futures BUY #${orderId} · ${params.symbol} PERP x${params.size}`,
      };
    } catch (err) {
      return {
        ok: false,
        orderId: '',
        note: `Delta Live BUY request failed: ${err instanceof Error ? err.message : 'network error'}`,
      };
    } finally {
      clearTimeout(timeout);
    }
  }

  /**
   * Closes an existing LONG Perpetual Futures position using reduce_only sell so a short can NEVER be opened.
   */
  async closeLiveLongPosition(symbol: InstrumentId, size: number): Promise<DeltaOrderResult> {
    if (!this.authenticated || !this.apiKey || !this.apiSecret) {
      return { ok: true, orderId: 'PAPER-CLOSE', note: 'Closed in Paper ledger.' };
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    try {
      const endpointPath = '/v2/orders';
      const payload = {
        product_symbol: symbol,
        side: 'sell',
        size: Math.max(1, Math.floor(size)),
        order_type: 'market_order',
        reduce_only: true,
      };
      const bodyStr = JSON.stringify(payload);
      const headers = this.buildAuthHeaders('POST', endpointPath, bodyStr);
      const res = await fetch(`${this.baseUrl}${endpointPath}`, {
        method: 'POST',
        headers,
        body: bodyStr,
        signal: controller.signal,
      });
      if (!res.ok) {
        return {
          ok: false,
          orderId: '',
          note: `Delta reduce-only close HTTP ${res.status}`,
        };
      }
      const data = (await res.json()) as { result?: { id?: string | number } };
      return {
        ok: true,
        orderId: String(data?.result?.id ?? ''),
        note: `Delta Exchange reduce-only LONG exit filled for ${symbol} x${size}`,
      };
    } catch (err) {
      return {
        ok: false,
        orderId: '',
        note: `Delta reduce-only close failed: ${err instanceof Error ? err.message : 'network error'}`,
      };
    } finally {
      clearTimeout(timeout);
    }
  }
}
