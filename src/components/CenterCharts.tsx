import React, { useState } from 'react';
import type { DeskSnapshot, SmcCandle } from '../types/trading';

interface CenterChartsProps {
  snapshot: DeskSnapshot;
}

function formatInr(n: number): string {
  const sign = n < 0 ? '-' : '';
  return `${sign}₹${Math.abs(Math.round(n)).toLocaleString('en-IN')}`;
}

function fmtUsd(val: number, dec: number): string {
  if (!Number.isFinite(val) || val <= 0) return '--';
  return `$${val.toLocaleString('en-US', {
    minimumFractionDigits: dec,
    maximumFractionDigits: dec,
  })}`;
}

interface FullSmcChartProps {
  candles: SmcCandle[];
  vwap: number;
  markPrice: number;
  upperBsl: number;
  lowerSsl: number;
  priceDecimals: number;
}

const FullWidthSmcChart: React.FC<FullSmcChartProps> = ({
  candles,
  vwap,
  markPrice,
  upperBsl,
  lowerSsl,
  priceDecimals,
}) => {
  if (candles.length === 0 || markPrice <= 0) {
    return (
      <div className="w-full h-[166px] flex flex-col items-center justify-center bg-[#040814] border border-sky-400/10 rounded text-center px-4">
        <div className="text-[12px] font-semibold text-amber-300 mb-1">
          Delta Exchange Live Feed Disconnected
        </div>
        <div className="text-[11px] font-mono text-slate-400 max-w-md">
          Zero simulated candles are generated. Click <strong className="text-emerald-300">Connect Delta Feed</strong> in the top bar (or add your Delta API Key in Settings) to load real 3m &amp; 15m Perpetual Futures candles.
        </div>
      </div>
    );
  }

  const w = 640;
  const h = 166;
  const padLeft = 10;
  const padRight = 58;
  const padTop = 16;
  const padBottom = 20;

  const highs = candles.map((c) => c.high);
  const lows = candles.map((c) => c.low);
  const maxP = Math.max(...highs, vwap, upperBsl, markPrice);
  const minP = Math.min(...lows, vwap, lowerSsl, markPrice);
  const padSpan = Math.max(0.00002, (maxP - minP) * 0.08);
  const yMax = maxP + padSpan;
  const yMin = minP - padSpan;
  const range = Math.max(0.00005, yMax - yMin);
  const axisDec = priceDecimals >= 3 ? priceDecimals : priceDecimals === 2 ? 2 : 0;

  const plotW = w - padLeft - padRight;
  const plotH = h - padTop - padBottom;
  const mapY = (p: number) => padTop + ((yMax - p) / range) * plotH;
  const stepX = plotW / Math.max(1, candles.length);

  const yBsl = mapY(upperBsl);
  const ySsl = mapY(lowerSsl);
  const yVwap = mapY(vwap);
  const yMark = mapY(markPrice);

  const gridLevels = [
    yMax - range * 0.12,
    yMax - range * 0.37,
    yMax - range * 0.63,
    yMax - range * 0.88,
  ];

  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-[166px] block select-none">
      {gridLevels.map((lvl, idx) => {
        const y = mapY(lvl);
        return (
          <g key={idx}>
            <line
              x1={padLeft}
              y1={y}
              x2={w - padRight}
              y2={y}
              stroke="rgba(148,163,184,0.11)"
              strokeWidth="0.7"
            />
            <text
              x={w - 4}
              y={y + 3}
              textAnchor="end"
              fill="#64748b"
              fontSize="8.8"
              fontFamily="JetBrains Mono, monospace"
            >
              {lvl.toFixed(axisDec)}
            </text>
          </g>
        );
      })}

      <line
        x1={padLeft}
        y1={yBsl}
        x2={w - padRight}
        y2={yBsl}
        stroke="#f43f5e"
        strokeWidth="1"
        strokeDasharray="4 4"
        opacity="0.65"
      />
      <text
        x={padLeft + 4}
        y={Math.max(11, yBsl - 3)}
        fill="#fda4af"
        fontSize="8.5"
        fontWeight="600"
        fontFamily="JetBrains Mono, monospace"
      >
        BSL {fmtUsd(upperBsl, axisDec)}
      </text>

      <line
        x1={padLeft}
        y1={ySsl}
        x2={w - padRight}
        y2={ySsl}
        stroke="#10b981"
        strokeWidth="1"
        strokeDasharray="4 4"
        opacity="0.65"
      />
      <text
        x={padLeft + 4}
        y={Math.min(h - padBottom - 3, ySsl - 3)}
        fill="#6ee7b7"
        fontSize="8.5"
        fontWeight="600"
        fontFamily="JetBrains Mono, monospace"
      >
        SSL {fmtUsd(lowerSsl, axisDec)}
      </text>

      <line
        x1={padLeft}
        y1={yVwap}
        x2={w - padRight}
        y2={yVwap}
        stroke="#8b5cf6"
        strokeWidth="1.2"
        strokeDasharray="3 3"
        opacity="0.85"
      />
      <text
        x={w - padRight - 4}
        y={Math.max(11, yVwap - 3)}
        textAnchor="end"
        fill="#c4b5fd"
        fontSize="8.5"
        fontWeight="600"
        fontFamily="JetBrains Mono, monospace"
      >
        VWAP {fmtUsd(vwap, axisDec)}
      </text>

      {candles.map((c, idx) => {
        const cx = padLeft + idx * stepX + stepX / 2;
        const bull = c.close >= c.open;
        const color = bull ? '#10b981' : '#f43f5e';
        const yHigh = mapY(c.high);
        const yLow = mapY(c.low);
        const yTop = mapY(Math.max(c.open, c.close));
        const yBot = mapY(Math.min(c.open, c.close));
        const bodyH = Math.max(3, yBot - yTop);
        const bodyW = Math.min(18, Math.max(7, stepX * 0.56));
        const showTime = idx % 2 === 0 || idx === candles.length - 1;

        return (
          <g key={`${c.time}-${idx}`}>
            <line x1={cx} y1={yHigh} x2={cx} y2={yLow} stroke={color} strokeWidth="1.5" />
            <rect
              x={cx - bodyW / 2}
              y={yTop}
              width={bodyW}
              height={bodyH}
              rx="1.5"
              fill={color}
              opacity="0.93"
            />
            {c.tag && (
              <g>
                <rect
                  x={cx - 14}
                  y={Math.max(2, yHigh - 13)}
                  width="28"
                  height="11"
                  rx="2.5"
                  fill={c.tag === 'BOS' || c.tag === 'HH' ? 'rgba(56,189,248,0.22)' : 'rgba(245,158,11,0.22)'}
                  stroke={c.tag === 'BOS' || c.tag === 'HH' ? '#38bdf8' : '#f59e0b'}
                  strokeWidth="0.6"
                />
                <text
                  x={cx}
                  y={Math.max(10, yHigh - 5)}
                  textAnchor="middle"
                  fill={c.tag === 'BOS' || c.tag === 'HH' ? '#7dd3fc' : '#fcd34d'}
                  fontSize="7.8"
                  fontWeight="700"
                  fontFamily="JetBrains Mono, monospace"
                >
                  {c.tag}
                </text>
              </g>
            )}
            {showTime && (
              <text
                x={cx}
                y={h - 5}
                textAnchor="middle"
                fill="#64748b"
                fontSize="8.2"
                fontFamily="JetBrains Mono, monospace"
              >
                {c.time}
              </text>
            )}
          </g>
        );
      })}

      <line
        x1={padLeft}
        y1={yMark}
        x2={w - padRight}
        y2={yMark}
        stroke="#38bdf8"
        strokeWidth="0.9"
        strokeDasharray="2 3"
        opacity="0.8"
      />
      <rect x={w - padRight + 2} y={yMark - 7.5} width="54" height="15" rx="3" fill="#0ea5e9" />
      <text
        x={w - padRight + 29}
        y={yMark + 3}
        textAnchor="middle"
        fill="#040814"
        fontSize="8.5"
        fontWeight="700"
        fontFamily="JetBrains Mono, monospace"
      >
        {markPrice.toFixed(axisDec)}
      </text>
    </svg>
  );
};

export const CenterCharts: React.FC<CenterChartsProps> = ({ snapshot }) => {
  const [smcTf, setSmcTf] = useState<'3m' | '15m'>('3m');
  const inst = snapshot.instruments[snapshot.activeInstrument];
  const liq = snapshot.evaluation.liquidityMap;
  const dec = inst.priceDecimals;
  const live = snapshot.delta.connected && inst.hasLiveData && inst.markPrice > 0;

  const ladderMin = live
    ? Math.min(liq.lowerSsl, liq.longLiqSupport, liq.markPrice) * 0.998
    : 0;
  const ladderMax = live
    ? Math.max(liq.upperBsl, liq.shortLiqResistance, liq.markPrice) * 1.002
    : 1;
  const ladderRange = Math.max(0.00005, ladderMax - ladderMin);
  const toPct = (v: number) => Math.max(3, Math.min(97, ((v - ladderMin) / ladderRange) * 100));

  return (
    <div className="border-t border-sky-400/12 px-3 py-2.5 space-y-2.5 flex-1 flex flex-col justify-between">
      {/* Data Streams: Capital | Net P&L | Upper BSL | Lower SSL */}
      <div className="grid grid-cols-4 gap-2">
        <div className="bg-[#060c1b] border border-sky-400/12 rounded-md px-2.5 py-1.5">
          <div className="flex items-center justify-between text-[11px] text-slate-400">
            <span>Capital</span>
            <span className="text-[9.5px] font-mono text-emerald-300/90">{snapshot.strategy.leverage}x Perp</span>
          </div>
          <div className="text-[13px] font-semibold font-mono tabular-nums text-slate-100">
            {formatInr(snapshot.capital.carryForwardCapital)}
          </div>
          <div className="text-[10px] font-mono text-slate-500 truncate">
            Free ₹{Math.round(snapshot.capital.availableCapital ?? 0).toLocaleString('en-IN')} · Used ₹{Math.round(snapshot.capital.deployedCapital ?? 0).toLocaleString('en-IN')}
          </div>
        </div>
        <div className="bg-[#060c1b] border border-sky-400/12 rounded-md px-2.5 py-1.5">
          <div className="flex items-center justify-between text-[11px] text-slate-400">
            <span>Net P&amp;L</span>
            <span className="text-[9.5px] font-mono text-amber-300/90">₹30/trd</span>
          </div>
          <div
            className={`text-[13px] font-semibold font-mono tabular-nums ${
              snapshot.capital.netPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
            }`}
          >
            {snapshot.capital.netPnl >= 0 ? '+' : ''}
            {formatInr(snapshot.capital.netPnl)}
          </div>
          <div className="text-[10px] font-mono text-slate-500 truncate">
            {snapshot.capital.netPnlPct >= 0 ? '+' : ''}{snapshot.capital.netPnlPct.toFixed(2)}% · Chg -₹{Math.round(snapshot.capital.totalChargesPaid ?? 0).toLocaleString('en-IN')}
          </div>
        </div>
        <div className="bg-[#060c1b] border border-sky-400/12 rounded-md px-2.5 py-1.5">
          <div className="text-[11px] text-slate-400">Upper BSL</div>
          <div className="text-[13px] font-semibold font-mono tabular-nums text-rose-300">
            {live ? fmtUsd(liq.upperBsl, dec) : '--'}
          </div>
          <div className="text-[10px] font-mono text-slate-500">
            {live ? `+$${Math.max(0, liq.upperBsl - liq.markPrice).toFixed(dec)} away` : 'Feed offline'}
          </div>
        </div>
        <div className="bg-[#060c1b] border border-sky-400/12 rounded-md px-2.5 py-1.5">
          <div className="text-[11px] text-slate-400">Lower SSL</div>
          <div className="text-[13px] font-semibold font-mono tabular-nums text-emerald-300">
            {live ? fmtUsd(liq.lowerSsl, dec) : '--'}
          </div>
          <div className="text-[10px] font-mono text-slate-500">
            {live ? `-$${Math.max(0, liq.markPrice - liq.lowerSsl).toFixed(dec)} away` : 'Feed offline'}
          </div>
        </div>
      </div>

      {/* Dedicated Daily Service Charge & Brokerage Calculator */}
      {snapshot.serviceCharges && (
        <div className="bg-[#060c1b] border border-amber-400/22 rounded-md px-2.5 py-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
            <div className="flex items-center gap-2">
              <span className="text-[11.5px] font-semibold text-amber-300">
                Daily Service Charge Calculator
              </span>
              <span className="text-[10px] font-mono text-slate-400">
                {snapshot.serviceCharges.istDate} IST · ₹{snapshot.serviceCharges.perTradeRateInr}/trade (₹10 Buy + ₹10 Sell + ₹10 Tax)
              </span>
            </div>
            <span className="text-[10.5px] font-mono tabular-nums text-slate-300">
              All-Time: <strong className="text-amber-300">₹{Math.round(snapshot.serviceCharges.allTimeChargesInr).toLocaleString('en-IN')}</strong> ({snapshot.serviceCharges.allTimeClosedTrades} closed)
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-5 gap-1.5 font-mono tabular-nums text-[10.5px]">
            <div className="bg-[#040814] border border-sky-400/12 rounded px-2 py-1">
              <div className="text-[9.5px] text-slate-400">Today Trades</div>
              <div className="text-[12px] font-bold text-slate-100">
                {snapshot.serviceCharges.todayTotalTrades}{' '}
                <span className="text-[9.5px] font-normal text-slate-400">
                  ({snapshot.serviceCharges.todayClosedTrades}C + {snapshot.serviceCharges.openPositionsCount}O)
                </span>
              </div>
            </div>
            <div className="bg-[#040814] border border-amber-400/28 rounded px-2 py-1">
              <div className="text-[9.5px] text-amber-300/90">Daily Total Charge</div>
              <div className="text-[12px] font-bold text-amber-300">
                ₹{Math.round(snapshot.serviceCharges.dailyTotalChargesInr).toLocaleString('en-IN')}
              </div>
            </div>
            <div className="bg-[#040814] border border-sky-400/12 rounded px-2 py-1">
              <div className="text-[9.5px] text-slate-400">Buy Brokerage</div>
              <div className="text-[12px] font-semibold text-sky-300">
                ₹{Math.round(snapshot.serviceCharges.buyBrokerageInr).toLocaleString('en-IN')}
              </div>
            </div>
            <div className="bg-[#040814] border border-sky-400/12 rounded px-2 py-1">
              <div className="text-[9.5px] text-slate-400">Sell Brokerage</div>
              <div className="text-[12px] font-semibold text-violet-300">
                ₹{Math.round(snapshot.serviceCharges.sellBrokerageInr).toLocaleString('en-IN')}
              </div>
            </div>
            <div className="bg-[#040814] border border-sky-400/12 rounded px-2 py-1">
              <div className="text-[9.5px] text-slate-400">Taxes &amp; Levies</div>
              <div className="text-[12px] font-semibold text-rose-300">
                ₹{Math.round(snapshot.serviceCharges.taxesInr).toLocaleString('en-IN')}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Cartographer Futures Liquidity Map */}
      <div className="bg-[#060c1b] border border-sky-400/12 rounded-md px-2.5 py-2">
        <div className="flex items-center justify-between mb-1.5">
          <span className="text-[12px] font-semibold text-slate-200">
            Cartographer Perp Liquidity Map
          </span>
          <span className="text-[11px] font-mono text-sky-300 truncate max-w-[65%]">
            {liq.sweepZone} {live ? `· Funding ${inst.fundingRatePct.toFixed(4)}%` : ''}
          </span>
        </div>

        <div className="relative h-7 flex items-center">
          <div className="w-full h-1.5 rounded-full bg-slate-800/90 relative overflow-hidden">
            <div
              className="absolute inset-y-0 left-0 bg-gradient-to-r from-emerald-500/45 via-sky-500/40 to-rose-500/45"
              style={{ width: live ? '100%' : '0%' }}
            />
          </div>
          {live && (
            <>
              <div
                className="absolute top-0.5 -translate-x-1/2 flex flex-col items-center"
                style={{ left: `${toPct(liq.lowerSsl)}%` }}
              >
                <div className="w-1.5 h-3.5 rounded-sm bg-emerald-400" />
                <span className="text-[9.5px] font-mono text-emerald-300 mt-0.5">SSL</span>
              </div>
              <div
                className="absolute top-0.5 -translate-x-1/2 flex flex-col items-center"
                style={{ left: `${toPct(liq.vwap)}%` }}
              >
                <div className="w-1.5 h-3.5 rounded-sm bg-violet-400" />
                <span className="text-[9.5px] font-mono text-violet-300 mt-0.5">VWAP</span>
              </div>
              <div
                className="absolute top-0.5 -translate-x-1/2 flex flex-col items-center"
                style={{ left: `${toPct(liq.upperBsl)}%` }}
              >
                <div className="w-1.5 h-3.5 rounded-sm bg-rose-400" />
                <span className="text-[9.5px] font-mono text-rose-300 mt-0.5">BSL</span>
              </div>
              <div
                className="absolute -top-0.5 -translate-x-1/2 flex flex-col items-center"
                style={{ left: `${toPct(liq.markPrice)}%` }}
              >
                <div className="w-2.5 h-2.5 rounded-full bg-sky-300 ring-2 ring-sky-400/50" />
              </div>
            </>
          )}
        </div>

        <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-400 mt-1">
          <span>Long-Liq {live ? fmtUsd(liq.longLiqSupport, dec) : '--'}</span>
          <span className="text-sky-300">
            Mark {live ? fmtUsd(liq.markPrice, dec) : '--'} · VWAP {live ? fmtUsd(inst.vwap, dec) : '--'}
          </span>
          <span>Short-Liq {live ? fmtUsd(liq.shortLiqResistance, dec) : '--'}</span>
        </div>
      </div>

      {/* FULL-WIDTH REAL DELTA PERPETUAL FUTURES SMC STRUCTURE CHART (3m / 15m) */}
      <div className="bg-[#060c1b] border border-sky-400/16 rounded-md p-2.5 flex-1 flex flex-col justify-between">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
          <div className="flex items-center gap-2">
            <span className="text-[12.5px] font-semibold text-slate-100">
              Real Delta SMC Chart — {inst.id} PERP ({smcTf})
            </span>
            <span className="text-[11px] font-mono text-sky-300">
              {smcTf === '3m' ? inst.smc.tf3mStructure : inst.smc.tf15mStructure}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-[11px] font-mono text-slate-400">
              {!live
                ? 'Zero Simulation'
                : inst.smc.deadCatBounceTrap
                  ? 'Dead-Cat Trap Blocked'
                  : inst.smc.engulfing !== 'NONE'
                    ? `${inst.smc.engulfing} Engulfing`
                    : inst.smc.choch
                      ? 'CHoCH Shift'
                      : inst.smc.bos
                        ? 'BOS Active'
                        : 'Equilibrium'}
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setSmcTf('3m')}
                className={`px-2 py-0.5 text-[11px] font-mono rounded transition-colors cursor-pointer ${
                  smcTf === '3m'
                    ? 'bg-sky-500/22 text-sky-200 border border-sky-400/45 font-semibold'
                    : 'text-slate-400 hover:text-slate-200 border border-transparent'
                }`}
              >
                3m
              </button>
              <button
                type="button"
                onClick={() => setSmcTf('15m')}
                className={`px-2 py-0.5 text-[11px] font-mono rounded transition-colors cursor-pointer ${
                  smcTf === '15m'
                    ? 'bg-violet-500/22 text-violet-200 border border-violet-400/45 font-semibold'
                    : 'text-slate-400 hover:text-slate-200 border border-transparent'
                }`}
              >
                15m
              </button>
            </div>
          </div>
        </div>

        <FullWidthSmcChart
          candles={live ? (smcTf === '3m' ? inst.smc.candles3m : inst.smc.candles15m) : []}
          vwap={inst.vwap}
          markPrice={live ? inst.markPrice : 0}
          upperBsl={liq.upperBsl}
          lowerSsl={liq.lowerSsl}
          priceDecimals={dec}
        />

        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-slate-400 mt-1.5 pt-1.5 border-t border-sky-400/10">
          <span>
            3m: <strong className="text-slate-200">{inst.smc.tf3mStructure}</strong>
          </span>
          <span>
            15m: <strong className="text-violet-300">{inst.smc.tf15mStructure}</strong>
          </span>
          <span>
            Sweeps:{' '}
            <strong className={inst.smc.sslSweep ? 'text-emerald-400' : inst.smc.bslSweep ? 'text-rose-400' : 'text-slate-300'}>
              {!live ? 'Offline' : inst.smc.sslSweep ? 'SSL Reclaim' : inst.smc.bslSweep ? 'BSL Reject' : 'None Active'}
            </strong>
          </span>
          <span>
            Perp Basis:{' '}
            <strong className={!live ? 'text-slate-500' : inst.perpBasis >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
              {live ? `${inst.perpBasis >= 0 ? '+' : '-'}$${Math.abs(inst.perpBasis).toFixed(dec)}` : '--'}
            </strong>
          </span>
        </div>
      </div>
    </div>
  );
};
