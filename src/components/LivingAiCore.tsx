import React from 'react';
import type {
  AgentEvaluation,
  AgentStatus,
  CoreState,
  InstrumentSnapshot,
  SevenAgentResult,
} from '../types/trading';

interface LivingAiCoreProps {
  instrument: InstrumentSnapshot;
  evaluation: SevenAgentResult;
  deltaConnected: boolean;
  selectedAgentId: string | null;
  onSelectAgent: (agent: AgentEvaluation) => void;
}

function getCorePalette(state: CoreState) {
  if (state === 'BUY_LONG') {
    return {
      primary: '#10b981',
      secondary: '#38bdf8',
      label: 'BUY LONG',
      textClass: 'text-emerald-400',
      badgeBg: 'bg-emerald-500/15 border-emerald-400/40 text-emerald-300',
    };
  }
  if (state === 'VETO') {
    return {
      primary: '#f43f5e',
      secondary: '#fb7185',
      label: 'VETO',
      textClass: 'text-rose-400',
      badgeBg: 'bg-rose-500/15 border-rose-400/40 text-rose-300',
    };
  }
  if (state === 'OFFLINE') {
    return {
      primary: '#64748b',
      secondary: '#f59e0b',
      label: 'OFFLINE',
      textClass: 'text-slate-400',
      badgeBg: 'bg-slate-800/80 border-slate-600/60 text-slate-300',
    };
  }
  return {
    primary: '#38bdf8',
    secondary: '#8b5cf6',
    label: 'SCANNING',
    textClass: 'text-sky-400',
    badgeBg: 'bg-sky-500/15 border-sky-400/40 text-sky-300',
  };
}

function getLedColor(status: AgentStatus): string {
  switch (status) {
    case 'ACTIVE':
      return '#10b981';
    case 'NOMINAL':
      return '#38bdf8';
    case 'CAUTION':
      return '#f59e0b';
    case 'VETO':
      return '#f43f5e';
    case 'OFFLINE':
      return '#475569';
  }
}

export const LivingAiCore: React.FC<LivingAiCoreProps> = ({
  instrument,
  evaluation,
  deltaConnected,
  selectedAgentId,
  onSelectAgent,
}) => {
  const live = deltaConnected && instrument.hasLiveData && instrument.markPrice > 0;
  const palette = getCorePalette(evaluation.coreState);
  const dec = instrument.priceDecimals;
  const fmtUsd = (v: number, d = dec) =>
    !Number.isFinite(v) || v <= 0
      ? '--'
      : `$${v.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })}`;

  const marketInputs = [
    {
      label: 'Mark vs VWAP',
      value: live ? fmtUsd(instrument.markPrice, dec) : '--',
      sub: live
        ? `${instrument.markPrice >= instrument.vwap ? '+' : '-'}$${Math.abs(instrument.markPrice - instrument.vwap).toFixed(dec)} · ${instrument.momentum.spotConfirmed ? 'Confirmed' : 'Divergent'}`
        : 'Awaiting Delta Feed',
      fillPct: live ? (instrument.momentum.spotConfirmed ? 84 : 46) : 0,
      barColor: !live ? '#475569' : instrument.markPrice >= instrument.vwap ? '#10b981' : '#f43f5e',
      y: 44,
    },
    {
      label: 'Perp Basis',
      value: live ? fmtUsd(instrument.spotPrice, dec) : '--',
      sub: live
        ? `Basis ${instrument.perpBasis >= 0 ? '+' : '-'}$${Math.abs(instrument.perpBasis).toFixed(dec)}`
        : 'Zero Simulation',
      fillPct: live ? instrument.momentum.basisAgreementPct : 0,
      barColor: !live ? '#475569' : instrument.perpBasis >= 0 ? '#38bdf8' : '#f43f5e',
      y: 102,
    },
    {
      label: 'Momentum 15s',
      value: live ? `${instrument.momentum.s15 >= 0 ? '+' : ''}${instrument.momentum.s15.toFixed(2)}%` : '--',
      sub: live
        ? `5s ${instrument.momentum.s5 >= 0 ? '+' : ''}${instrument.momentum.s5.toFixed(2)}% · 60s ${instrument.momentum.s60 >= 0 ? '+' : ''}${instrument.momentum.s60.toFixed(2)}%`
        : 'Static (Offline)',
      fillPct: live ? Math.min(96, Math.max(18, 50 + instrument.momentum.s15 * 450)) : 0,
      barColor: !live ? '#475569' : instrument.momentum.s15 >= 0 ? '#10b981' : '#f43f5e',
      y: 160,
    },
    {
      label: 'L2 Orderbook',
      value: live ? `${instrument.orderFlow.buyPct}/${instrument.orderFlow.sellPct}` : '--',
      sub: !live
        ? 'No Live Book'
        : instrument.orderFlow.buyWallTrap
          ? 'Ask-Wall Trap!'
          : `Spread ${instrument.orderFlow.spreadBps.toFixed(1)} bps`,
      fillPct: live ? instrument.orderFlow.buyPct : 0,
      barColor: !live ? '#475569' : instrument.orderFlow.buyPct >= 50 ? '#10b981' : '#8b5cf6',
      y: 218,
    },
    {
      label: 'Funding & OI',
      value: live ? `${instrument.fundingRatePct.toFixed(4)}%` : '--',
      sub: !live
        ? 'Connect Delta Feed'
        : `OI $${(instrument.futuresProfile.openInterestUsd / 1_000_000).toFixed(2)}M · ${instrument.smc.tf3mStructure}`,
      fillPct: live ? Math.min(95, Math.max(25, instrument.orderFlow.buyPct)) : 0,
      barColor: !live ? '#475569' : instrument.smc.deadCatBounceTrap ? '#f43f5e' : '#8b5cf6',
      y: 276,
    },
  ];

  const agentYs = [30, 73, 116, 159, 202, 245, 288];
  const coreCx = 350;
  const coreCy = 159;

  const makePolygonPoints = (sides: number, radius: number, rotDeg = -90): string =>
    Array.from({ length: sides }, (_, i) => {
      const rad = ((rotDeg + (360 / sides) * i) * Math.PI) / 180;
      return `${(Math.cos(rad) * radius).toFixed(2)},${(Math.sin(rad) * radius).toFixed(2)}`;
    }).join(' ');

  const hexOuterPts = makePolygonPoints(6, 72, -90);
  const hexInnerPts = makePolygonPoints(6, 56, -90);
  const hexMicroPts = makePolygonPoints(6, 47, -90);
  const hexWireframePts = makePolygonPoints(6, 86, 0);
  const hexVertexCoords = Array.from({ length: 6 }, (_, i) => {
    const rad = (((-90 + 60 * i) * Math.PI) / 180);
    return { x: Math.cos(rad) * 72, y: Math.sin(rad) * 72 };
  });

  const convR = 95;
  const convCirc = 2 * Math.PI * convR;
  const convDashOffset = convCirc - (evaluation.convictionPct / 100) * convCirc;

  const coreSubLabel = live
    ? `${instrument.id} PERP · BUY-ONLY`
    : 'AWAITING DELTA FEED';

  const confluenceChips = [
    { label: live ? 'DELTA LIVE' : 'FEED OFF', ok: live },
    { label: 'FUTURES BUY-ONLY', ok: true },
    { label: live ? `BIDS ${instrument.orderFlow.buyPct}%` : 'BIDS --', ok: live && instrument.orderFlow.buyPct >= 54 },
    { label: live && instrument.smc.bos ? 'SMC BOS' : 'SMC WAIT', ok: live && (instrument.smc.bos || instrument.smc.sslSweep) },
    { label: evaluation.guardianCheck.allowed ? 'AEGIS OK' : 'AEGIS LOCK', ok: evaluation.guardianCheck.allowed },
  ];

  return (
    <div className="relative w-full">
      {/* Header Ribbon */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 pt-2.5 pb-2 border-b border-sky-400/12">
        <div className="flex items-center gap-2 min-w-0">
          <h2 className="text-[13px] font-semibold tracking-tight text-slate-100 whitespace-nowrap">
            UltrasonicOS AI Core · Hex-Swarm Matrix
          </h2>
          <span className="text-[11px] font-mono text-slate-400 truncate">
            {instrument.id} · DELTA · PERP LONG-ONLY
          </span>
        </div>
        <div className="flex items-center gap-2 shrink-0 font-mono tabular-nums text-[11px]">
          <span className={`px-1.5 py-0.5 rounded border text-[10.5px] font-semibold ${palette.badgeBg}`}>
            {palette.label}
          </span>
          <span className="text-slate-300">
            CONV <strong className="text-slate-100">{evaluation.convictionScore.toFixed(1)}/10</strong>
          </span>
          <span className="text-slate-600">·</span>
          <span className={live ? 'text-emerald-300' : 'text-amber-300'}>
            {live ? 'Real WS' : 'Disconnected'}
          </span>
        </div>
      </div>

      {/* Top Confluence Signal Strip */}
      <div className="px-3 py-1.5 border-b border-sky-400/10 bg-[#050b1a]/80 flex items-center justify-between gap-2 overflow-x-auto">
        <div className="flex items-center gap-1.5 shrink-0">
          {confluenceChips.map((chip) => (
            <span
              key={chip.label}
              className={`px-1.5 py-0.5 rounded text-[10.5px] font-mono tabular-nums border whitespace-nowrap ${
                chip.ok
                  ? 'bg-emerald-500/12 border-emerald-400/30 text-emerald-300'
                  : 'bg-slate-900/90 border-slate-700/70 text-slate-400'
              }`}
            >
              {chip.label}
            </span>
          ))}
        </div>
        <span
          className={`text-[10.5px] font-mono whitespace-nowrap shrink-0 ${
            !live
              ? 'text-amber-300'
              : instrument.smc.deadCatBounceTrap
                ? 'text-rose-400'
                : instrument.regime.isConsolidating
                  ? 'text-amber-300'
                  : 'text-emerald-300'
          }`}
        >
          {!live
            ? 'Zero Simulation · Market Static Until Connected'
            : instrument.smc.deadCatBounceTrap
              ? 'Dead-Cat Bounce Blocked'
              : instrument.regime.isConsolidating
                ? `Chop Filter Active (ER ${instrument.regime.efficiencyRatio.toFixed(2)}) · Skipping`
                : `${instrument.regime.label} (ER ${instrument.regime.efficiencyRatio.toFixed(2)})`}
        </span>
      </div>

      {/* Cybernetic Hexagonal Quantum Core & 7-Agent Swarm Matrix SVG */}
      <div className="w-full px-1.5 pt-1 pb-0.5">
        <svg
          viewBox="0 0 720 318"
          className="w-full h-auto block select-none"
          role="img"
          aria-label="UltrasonicOS Hexagonal Quantum AI Core connecting 5 Delta Perpetual Futures sensors to 7 Swarm Agents"
        >
          <defs>
            <radialGradient id="hexAuraGrad" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor={palette.primary} stopOpacity={live ? '0.46' : '0.18'} />
              <stop offset="55%" stopColor={palette.secondary} stopOpacity={live ? '0.18' : '0.07'} />
              <stop offset="100%" stopColor={palette.primary} stopOpacity="0" />
            </radialGradient>
            <linearGradient id="hexPrismGrad" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor={palette.primary} stopOpacity="0.42" />
              <stop offset="48%" stopColor="#0a1630" stopOpacity="0.96" />
              <stop offset="100%" stopColor={palette.secondary} stopOpacity="0.34" />
            </linearGradient>
            <linearGradient id="radarWedgeGrad" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor={palette.primary} stopOpacity="0.42" />
              <stop offset="100%" stopColor={palette.primary} stopOpacity="0" />
            </linearGradient>
            <linearGradient id="busInGrad" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#38bdf8" stopOpacity={live ? '0.28' : '0.10'} />
              <stop offset="100%" stopColor={palette.primary} stopOpacity={live ? '0.82' : '0.25'} />
            </linearGradient>
            <linearGradient id="busOutGrad" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor={palette.primary} stopOpacity={live ? '0.82' : '0.25'} />
              <stop offset="100%" stopColor="#8b5cf6" stopOpacity={live ? '0.36' : '0.12'} />
            </linearGradient>
            <pattern id="hexGridBg" width="22" height="19" patternUnits="userSpaceOnUse">
              <path
                d="M 5.5 0 L 16.5 0 L 22 9.5 L 16.5 19 L 5.5 19 L 0 9.5 Z"
                fill="none"
                stroke="rgba(56,189,248,0.065)"
                strokeWidth="0.6"
              />
            </pattern>
            <filter id="prismGlow" x="-30%" y="-30%" width="160%" height="160%">
              <feGaussianBlur stdDeviation="2.8" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>

          <rect
            x="194"
            y="8"
            width="312"
            height="302"
            rx="10"
            fill="url(#hexGridBg)"
            stroke="rgba(56,189,248,0.14)"
            strokeWidth="0.8"
          />

          <g stroke={palette.primary} strokeWidth="1.4" fill="none" opacity="0.65">
            <path d="M 198 22 L 198 12 L 212 12" />
            <path d="M 488 12 L 502 12 L 502 22" />
            <path d="M 198 296 L 198 306 L 212 306" />
            <path d="M 488 306 L 502 306 L 502 296" />
          </g>

          {/* 4 Corner Telemetry HUD Pods */}
          <g transform="translate(204, 16)">
            <polygon points="0,6 6,0 92,0 92,28 86,34 0,34" fill="#071022" stroke="rgba(56,189,248,0.26)" strokeWidth="0.9" />
            <text x="8" y="13" fill="#94a3b8" fontSize="9" fontFamily="Plus Jakarta Sans, sans-serif">5s Impulse</text>
            <text
              x="8"
              y="27"
              fill={!live ? '#64748b' : instrument.momentum.s5 >= 0 ? '#10b981' : '#f43f5e'}
              fontSize="11"
              fontWeight="700"
              fontFamily="JetBrains Mono, monospace"
            >
              {live ? `${instrument.momentum.s5 >= 0 ? '+' : ''}${instrument.momentum.s5.toFixed(2)}%` : '--'}
            </text>
          </g>

          <g transform="translate(404, 16)">
            <polygon points="0,0 86,0 92,6 92,34 6,34 0,28" fill="#071022" stroke="rgba(139,92,246,0.28)" strokeWidth="0.9" />
            <text x="8" y="13" fill="#94a3b8" fontSize="9" fontFamily="Plus Jakarta Sans, sans-serif">60s Trend</text>
            <text
              x="8"
              y="27"
              fill={!live ? '#64748b' : instrument.momentum.s60 >= 0 ? '#38bdf8' : '#f43f5e'}
              fontSize="11"
              fontWeight="700"
              fontFamily="JetBrains Mono, monospace"
            >
              {live ? `${instrument.momentum.s60 >= 0 ? '+' : ''}${instrument.momentum.s60.toFixed(2)}%` : '--'}
            </text>
          </g>

          <g transform="translate(204, 268)">
            <polygon points="0,0 122,0 128,6 128,34 6,34 0,28" fill="#071022" stroke="rgba(56,189,248,0.26)" strokeWidth="0.9" />
            <text x="8" y="13" fill="#94a3b8" fontSize="9" fontFamily="Plus Jakarta Sans, sans-serif">Perp OI Regime</text>
            <text
              x="8"
              y="27"
              fill={live ? '#38bdf8' : '#64748b'}
              fontSize="9.8"
              fontWeight="600"
              fontFamily="JetBrains Mono, monospace"
            >
              {live ? instrument.futuresProfile.oiTrend.replace('_', ' ') : 'OFFLINE'}
            </text>
          </g>

          <g transform="translate(368, 268)">
            <polygon points="6,0 128,0 128,28 122,34 0,34 0,6" fill="#071022" stroke="rgba(139,92,246,0.28)" strokeWidth="0.9" />
            <text x="8" y="13" fill="#94a3b8" fontSize="9" fontFamily="Plus Jakarta Sans, sans-serif">15m HTF SMC</text>
            <text
              x="8"
              y="27"
              fill={live ? '#c4b5fd' : '#64748b'}
              fontSize="9.8"
              fontWeight="600"
              fontFamily="JetBrains Mono, monospace"
            >
              {live ? instrument.smc.tf15mStructure : 'Awaiting Feed'}
            </text>
          </g>

          {/* Left PCB Bus Traces */}
          {marketInputs.map((inp, idx) => {
            const kneeX = 218 + (idx === 2 ? 18 : idx === 1 || idx === 3 ? 10 : 2);
            const pathD = `M 184 ${inp.y} L ${kneeX} ${inp.y} L ${coreCx - 86} ${coreCy}`;
            return (
              <g key={inp.label}>
                <path d={pathD} fill="none" stroke="url(#busInGrad)" strokeWidth="1.25" />
                <circle cx={kneeX} cy={inp.y} r="2.2" fill="#0c1830" stroke={palette.primary} strokeWidth="1" />
                {live && (
                  <path
                    d={pathD}
                    fill="none"
                    stroke={palette.primary}
                    strokeWidth="2.2"
                    strokeLinecap="round"
                    className="animate-packet-in"
                    style={{ animationDelay: `${idx * -0.29}s` }}
                    filter="url(#prismGlow)"
                  />
                )}
              </g>
            );
          })}

          {/* Right PCB Bus Traces */}
          {evaluation.agents.map((agent, idx) => {
            const ay = agentYs[idx] ?? 159;
            const kneeX = 480 - (idx === 3 ? 18 : idx === 2 || idx === 4 ? 10 : 2);
            const pathD = `M ${coreCx + 86} ${coreCy} L ${kneeX} ${ay} L 514 ${ay}`;
            const ledColor = getLedColor(agent.status);
            return (
              <g key={agent.id}>
                <path d={pathD} fill="none" stroke="url(#busOutGrad)" strokeWidth="1.2" />
                <circle cx={kneeX} cy={ay} r="2.1" fill="#0c1830" stroke={ledColor} strokeWidth="1" />
                {live && (
                  <path
                    d={pathD}
                    fill="none"
                    stroke={ledColor}
                    strokeWidth="2.1"
                    strokeLinecap="round"
                    className="animate-packet-out"
                    style={{ animationDelay: `${idx * -0.22}s` }}
                    filter="url(#prismGlow)"
                  />
                )}
              </g>
            );
          })}

          {/* Left 5 Sensor Modules */}
          {marketInputs.map((inp) => (
            <g key={`node-${inp.label}`} transform={`translate(6, ${inp.y - 24})`}>
              <polygon
                points="0,0 171,0 178,7 178,41 171,48 0,48"
                fill="#081226"
                stroke="rgba(56,189,248,0.24)"
                strokeWidth="1"
              />
              <rect x="0" y="6" width="2.5" height="36" rx="1" fill={inp.barColor} opacity="0.9" />
              <circle cx="178" cy="24" r="3" fill={palette.primary} />
              <text x="10" y="15" fill="#94a3b8" fontSize="10" fontWeight="500" fontFamily="Plus Jakarta Sans, sans-serif">
                {inp.label}
              </text>
              <text x="167" y="15" textAnchor="end" fill="#f1f5f9" fontSize="11" fontWeight="700" fontFamily="JetBrains Mono, monospace">
                {inp.value}
              </text>
              <text x="10" y="29" fill={live ? '#38bdf8' : '#64748b'} fontSize="9.2" fontFamily="JetBrains Mono, monospace">
                {inp.sub}
              </text>
              <rect x="10" y="36" width="157" height="4" rx="1.5" fill="#0f1b36" />
              {inp.fillPct > 0 && (
                <rect
                  x="10"
                  y="36"
                  width={Math.max(12, Math.round((inp.fillPct / 100) * 157))}
                  height="4"
                  rx="1.5"
                  fill={inp.barColor}
                  opacity="0.9"
                />
              )}
            </g>
          ))}

          {/* CENTRAL HEXAGONAL QUANTUM AI CORE */}
          <g transform={`translate(${coreCx}, ${coreCy})`}>
            <circle cx="0" cy="0" r="108" fill="url(#hexAuraGrad)" className={live ? 'animate-aura-breath' : ''} />

            <circle cx="0" cy="0" r={convR} fill="none" stroke="rgba(148,163,184,0.14)" strokeWidth="2.5" />
            <circle
              cx="0"
              cy="0"
              r={convR}
              fill="none"
              stroke={palette.primary}
              strokeWidth="2.8"
              strokeLinecap="round"
              strokeDasharray={convCirc}
              strokeDashoffset={convDashOffset}
              transform="rotate(-90)"
              opacity="0.88"
              filter={live ? 'url(#prismGlow)' : undefined}
            />

            <g className={live ? 'animate-orbit-slow-ccw' : ''}>
              <polygon
                points={hexWireframePts}
                fill="none"
                stroke={palette.secondary}
                strokeWidth="1.2"
                strokeDasharray="14 6 3 6"
                opacity="0.72"
              />
              {[0, 120, 240].map((rot) => (
                <path
                  key={rot}
                  d="M -26 -80 A 84 84 0 0 1 26 -80"
                  fill="none"
                  stroke={palette.primary}
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  transform={`rotate(${rot})`}
                  opacity="0.78"
                />
              ))}
            </g>

            {live && (
              <g className="animate-radar-sweep">
                <path d="M 0 0 L 0 -82 A 82 82 0 0 1 58 -58 Z" fill="url(#radarWedgeGrad)" opacity="0.55" />
                <line x1="0" y1="0" x2="0" y2="-82" stroke={palette.primary} strokeWidth="1.3" opacity="0.85" />
                <circle cx="0" cy="-82" r="3.2" fill={palette.primary} filter="url(#prismGlow)" />
              </g>
            )}

            <polygon
              points={hexOuterPts}
              fill="rgba(6, 12, 27, 0.72)"
              stroke={palette.primary}
              strokeWidth="1.4"
              opacity="0.82"
            />
            {hexVertexCoords.map((pt, idx) => (
              <g key={idx}>
                <line x1="0" y1="0" x2={pt.x} y2={pt.y} stroke={palette.secondary} strokeWidth="0.6" opacity="0.24" />
                <circle
                  cx={pt.x}
                  cy={pt.y}
                  r="3"
                  fill="#040814"
                  stroke={idx % 2 === 0 ? palette.primary : palette.secondary}
                  strokeWidth="1.5"
                />
              </g>
            ))}

            <g className={live ? 'animate-core-pulse' : ''}>
              <polygon
                points={hexInnerPts}
                fill="url(#hexPrismGrad)"
                stroke={palette.primary}
                strokeWidth="2"
                filter={live ? 'url(#prismGlow)' : undefined}
              />
              <polygon
                points={hexMicroPts}
                fill="none"
                stroke="rgba(255,255,255,0.2)"
                strokeWidth="0.9"
                strokeDasharray="6 3"
              />

              <text x="0" y="-19" textAnchor="middle" fill="#94a3b8" fontSize="8.6" fontWeight="700" letterSpacing="1.6" fontFamily="JetBrains Mono, monospace">
                SWARM CORE
              </text>
              <text x="0" y="2" textAnchor="middle" fill="#ffffff" fontSize="13.5" fontWeight="800" letterSpacing="0.4" fontFamily="Plus Jakarta Sans, sans-serif">
                {palette.label}
              </text>
              <text x="0" y="19" textAnchor="middle" fill={palette.primary} fontSize="11.5" fontWeight="700" fontFamily="JetBrains Mono, monospace">
                {evaluation.convictionPct}% · {evaluation.convictionScore.toFixed(1)}/10
              </text>
              <text x="0" y="32" textAnchor="middle" fill="#cbd5e1" fontSize="7.8" fontFamily="JetBrains Mono, monospace">
                {coreSubLabel}
              </text>
            </g>
          </g>

          {/* Right 7 Tactical Swarm Agent Modules */}
          {evaluation.agents.map((agent, idx) => {
            const ay = agentYs[idx] ?? 159;
            const ledColor = getLedColor(agent.status);
            const isSelected = selectedAgentId === agent.id;
            const activeSegments = Math.max(0, Math.min(10, Math.round(agent.confidencePct / 10)));

            return (
              <g
                key={agent.id}
                transform={`translate(514, ${ay - 18})`}
                onClick={() => onSelectAgent(agent)}
                style={{ cursor: 'pointer' }}
              >
                <polygon
                  points="7,0 200,0 200,29 193,36 0,36 0,7"
                  fill={isSelected ? '#122246' : '#081226'}
                  stroke={isSelected ? ledColor : 'rgba(56,189,248,0.24)'}
                  strokeWidth={isSelected ? '1.5' : '1'}
                />
                <circle cx="0" cy="18" r="2.8" fill={ledColor} />

                <g transform="translate(17, 18)">
                  <polygon
                    points="0,-10 8.6,-5 8.6,5 0,10 -8.6,5 -8.6,-5"
                    fill="#040814"
                    stroke={ledColor}
                    strokeWidth="1.2"
                  />
                  <circle
                    cx="0"
                    cy="0"
                    r="3.2"
                    fill={ledColor}
                    className={live ? 'animate-led' : ''}
                    filter={live ? 'url(#prismGlow)' : undefined}
                  />
                </g>

                <text x="31" y="14" fill="#f8fafc" fontSize="10.8" fontWeight="600" fontFamily="Plus Jakarta Sans, sans-serif">
                  {agent.name}
                </text>
                <text x="104" y="14" fill="#94a3b8" fontSize="9" fontFamily="JetBrains Mono, monospace">
                  {agent.metricValue}
                </text>
                <text x="192" y="14.5" textAnchor="end" fill={ledColor} fontSize="11.2" fontWeight="700" fontFamily="JetBrains Mono, monospace">
                  {agent.confidencePct}%
                </text>

                {Array.from({ length: 10 }, (_, segIdx) => (
                  <rect
                    key={segIdx}
                    x={31 + segIdx * 16.2}
                    y="22.5"
                    width="13.5"
                    height="4.5"
                    rx="1"
                    fill={segIdx < activeSegments ? ledColor : '#0f1b36'}
                    opacity={segIdx < activeSegments ? 0.92 : 0.75}
                  />
                ))}
              </g>
            );
          })}
        </svg>
      </div>

      {/* Live 5-Level Perpetual Futures Orderbook Matrix (Replaces Option Chain Put-Call Parity) */}
      <div className="px-3 pb-2 pt-1 border-t border-sky-400/10">
        <div className="flex items-center justify-between mb-1">
          <span className="text-[11.5px] font-semibold text-slate-200">
            Delta Perpetual Futures L2 Orderbook (Top 5 Levels · USD)
          </span>
          <span className="text-[11px] font-mono tabular-nums text-sky-300">
            {live
              ? `Mark ${fmtUsd(instrument.markPrice, dec)} · Spot ${fmtUsd(instrument.spotPrice, dec)} · Funding ${instrument.fundingRatePct.toFixed(4)}%`
              : 'Disconnected — Zero Simulated Book'}
          </span>
        </div>

        {!live || (instrument.orderBook.bids.length === 0 && instrument.orderBook.asks.length === 0) ? (
          <div className="rounded px-3 py-2 bg-[#060c1b] border border-sky-400/12 text-center text-[11px] font-mono text-slate-400">
            Connect Delta Exchange live feed to stream real L2 Perpetual Futures Bid/Ask depth (no options, no simulation).
          </div>
        ) : (
          <div className="grid grid-cols-5 gap-1.5 font-mono tabular-nums">
            {Array.from({ length: 5 }, (_, idx) => {
              const bid = instrument.orderBook.bids[idx];
              const ask = instrument.orderBook.asks[idx];
              return (
                <div
                  key={idx}
                  className={`rounded px-2 py-1 border ${
                    idx === 0
                      ? 'bg-sky-500/14 border-sky-400/45'
                      : 'bg-[#060c1b] border-sky-400/12'
                  }`}
                >
                  <div className="flex items-center justify-between text-[10px] text-emerald-300">
                    <span>B{idx + 1} ${bid ? bid.price.toFixed(dec) : '--'}</span>
                    <span className="text-slate-400">{bid ? Math.round(bid.size) : 0}</span>
                  </div>
                  <div className="flex items-center justify-between text-[10px] text-rose-300 mt-0.5">
                    <span>A{idx + 1} ${ask ? ask.price.toFixed(dec) : '--'}</span>
                    <span className="text-slate-400">{ask ? Math.round(ask.size) : 0}</span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
