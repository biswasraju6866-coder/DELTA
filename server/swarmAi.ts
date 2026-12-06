import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import type { DeskSnapshot } from '../src/types/trading.ts';

function getGeminiClient(): GoogleGenAI | null {
  const key = process.env.GEMINI_API_KEY;
  if (!key || key === 'MY_GEMINI_API_KEY' || key.trim().length < 10) {
    return null;
  }
  return new GoogleGenAI({
    apiKey: key,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function fmtUsd(val: number, dec: number): string {
  if (!Number.isFinite(val) || val <= 0) return '--';
  return `$${val.toLocaleString('en-US', {
    minimumFractionDigits: dec,
    maximumFractionDigits: dec,
  })}`;
}

export function buildDeterministicSwarmReply(
  prompt: string,
  snapshot: DeskSnapshot,
): { agent: string; answer: string; source: 'ULTRASONIC_ENGINE' } {
  const q = prompt.trim().toLowerCase();
  const inst = snapshot.instruments[snapshot.activeInstrument];
  const ev = snapshot.evaluation;
  const dec = inst.priceDecimals;

  if (!snapshot.delta.connected || !inst.hasLiveData) {
    return {
      agent: 'Scout',
      source: 'ULTRASONIC_ENGINE',
      answer:
        'Delta Exchange real feed is currently DISCONNECTED. Zero simulation is active — connect Delta Exchange from the header or Settings to stream live Perpetual Futures (BUY-ONLY, no options).',
    };
  }

  if (q === 'why?' || q.includes('why')) {
    return {
      agent: 'Analyst',
      source: 'ULTRASONIC_ENGINE',
      answer: `${ev.whyThisTrade} Invalidations: ${ev.invalidationConditions.join(' | ')}`,
    };
  }

  if (q.includes('liquidity') || q.includes('bsl') || q.includes('ssl') || q.includes('oi')) {
    return {
      agent: 'Cartographer',
      source: 'ULTRASONIC_ENGINE',
      answer: `${inst.id} PERP Liquidity — Upper BSL: ${fmtUsd(ev.liquidityMap.upperBsl, dec)}, Lower SSL: ${fmtUsd(ev.liquidityMap.lowerSsl, dec)}, Short-Liq Zone: ${fmtUsd(ev.liquidityMap.shortLiqResistance, dec)}, Long-Liq Support: ${fmtUsd(ev.liquidityMap.longLiqSupport, dec)}, VWAP: ${fmtUsd(inst.vwap, dec)}. Funding ${inst.fundingRatePct.toFixed(4)}%, OI $${(inst.futuresProfile.openInterestUsd / 1_000_000).toFixed(2)}M (${inst.futuresProfile.oiTrend.replace('_', ' ')}).`,
    };
  }

  if (q.includes('guardian') || q.includes('risk') || q.includes('aegis') || q.includes('kill')) {
    const g = ev.guardianCheck;
    return {
      agent: 'Guardian',
      source: 'ULTRASONIC_ENGINE',
      answer: `AEGIS Guardian (Futures BUY-ONLY): ${g.reason}. Daily loss used ${g.dailyLossUsedPct.toFixed(1)}% of ₹${g.dailyLossLimitInr.toLocaleString('en-IN')}, Trades ${g.tradesToday}/${g.maxTradesPerDay}, Loss Streak ${g.consecutiveLosses}/${g.maxConsecutiveLosses}, Cooldown ${g.cooldownRemainingSec}s.`,
    };
  }

  if (q.includes('basis') || q.includes('funding') || q.includes('perp') || q.includes('future')) {
    return {
      agent: 'Hunter',
      source: 'ULTRASONIC_ENGINE',
      answer: `${inst.id} Delta Perpetual Futures: Mark ${fmtUsd(inst.markPrice, dec)} vs Spot ${fmtUsd(inst.spotPrice, dec)} (Basis ${inst.perpBasis >= 0 ? '+' : '-'}$${Math.abs(inst.perpBasis).toFixed(dec)} / ${inst.perpBasisPct.toFixed(3)}%), Funding ${inst.fundingRatePct.toFixed(4)}%, L2 Orderbook ${inst.orderFlow.buyPct}% Bids / ${inst.orderFlow.sellPct}% Asks.`,
    };
  }

  return {
    agent: 'UltrasonicOS Core',
    source: 'ULTRASONIC_ENGINE',
    answer: `Delta ${inst.id} PERP [${ev.coreState}] · Futures BUY-ONLY (${snapshot.strategy.leverage}x) · Conviction ${ev.convictionScore.toFixed(1)}/10 · Mark ${fmtUsd(inst.markPrice, dec)} · L2 Buy ${inst.orderFlow.buyPct}% / Sell ${inst.orderFlow.sellPct}% · 3m ${inst.smc.tf3mStructure}.`,
  };
}

export async function askSwarmConsole(
  prompt: string,
  snapshot: DeskSnapshot,
): Promise<{ agent: string; answer: string; source: 'GEMINI' | 'ULTRASONIC_ENGINE'; error?: string }> {
  const cleanPrompt = prompt.trim().slice(0, 400);
  const lower = cleanPrompt.toLowerCase();

  if (!snapshot.delta.connected || lower === 'why?' || lower === 'liquidity' || lower === 'guardian') {
    return buildDeterministicSwarmReply(cleanPrompt, snapshot);
  }

  const ai = getGeminiClient();
  if (!ai) {
    return buildDeterministicSwarmReply(cleanPrompt, snapshot);
  }

  const inst = snapshot.instruments[snapshot.activeInstrument];
  const ev = snapshot.evaluation;
  const contextBlock = JSON.stringify({
    exchange: 'Delta Exchange India (REAL 24x7 Perpetual Futures BUY-ONLY — NO Options, NO Shorting, ZERO Simulation)',
    activeInstrument: inst.id,
    markPriceUsd: inst.markPrice,
    spotPriceUsd: inst.spotPrice,
    perpBasisUsd: inst.perpBasis,
    fundingRatePct: inst.fundingRatePct,
    openInterestUsd: inst.futuresProfile.openInterestUsd,
    leverage: snapshot.strategy.leverage,
    orderFlow: inst.orderFlow,
    smc: {
      tf3m: inst.smc.tf3mStructure,
      tf15m: inst.smc.tf15mStructure,
      bos: inst.smc.bos,
      choch: inst.smc.choch,
      sslSweep: inst.smc.sslSweep,
      bslSweep: inst.smc.bslSweep,
      deadCatBounceTrap: inst.smc.deadCatBounceTrap,
      upperBslUsd: inst.smc.upperBsl,
      lowerSslUsd: inst.smc.lowerSsl,
    },
    coreState: ev.coreState,
    convictionScore: ev.convictionScore,
    whyThisTrade: ev.whyThisTrade,
    invalidations: ev.invalidationConditions,
    guardian: ev.guardianCheck,
    capitalInr: snapshot.capital,
    openPositions: snapshot.positions.map((p) => ({
      symbol: p.symbol,
      qty: p.qty,
      leverage: p.leverage,
      entryUsd: p.entryPrice,
      markUsd: p.currentPrice,
      liqUsd: p.liqPrice,
      deployedInr: p.deployedInr,
      unrealizedPnlInr: p.unrealizedPnl,
      trailingSlUsd: p.trailingSl,
    })),
    topSetup: ev.topFuturesSetups[0],
  });

  try {
    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: `Live Delta Exchange Perpetual Futures Telemetry:\n${contextBlock}\n\nTrader Question: ${cleanPrompt}`,
      config: {
        systemInstruction:
          'You are the UltrasonicOS 7-Agent Delta Exchange Perpetual Futures BUY-ONLY Desk Swarm. This desk trades ONLY Perpetual Futures LONG (Buy) — NEVER recommend options (CE/PE) or short selling. Quote crypto prices in USD ($) and capital/margin/P&L in INR (₹). Answer concisely in 2-3 institutional sentences using exact numbers from the telemetry.',
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      },
    });
    const text = response.text?.trim();
    if (!text) {
      return buildDeterministicSwarmReply(cleanPrompt, snapshot);
    }
    return {
      agent: 'Analyst + Swarm AI',
      answer: text,
      source: 'GEMINI',
    };
  } catch (err) {
    const fallback = buildDeterministicSwarmReply(cleanPrompt, snapshot);
    return {
      ...fallback,
      error: err instanceof Error ? err.message : 'Swarm AI request failed',
    };
  }
}
