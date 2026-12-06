import React, { useEffect, useState } from 'react';
import { Save, X } from 'lucide-react';
import type { DeskSnapshot } from '../types/trading';

interface SettingsDrawerProps {
  snapshot: DeskSnapshot;
  open: boolean;
  onClose: () => void;
  onSave: (payload: {
    delta?: {
      baseUrl: string;
      apiKey: string;
      apiSecret: string;
      accountLabel: string;
    };
    strategy: DeskSnapshot['strategy'];
    risk: DeskSnapshot['risk'];
  }) => Promise<void>;
}

export const SettingsDrawer: React.FC<SettingsDrawerProps> = ({
  snapshot,
  open,
  onClose,
  onSave,
}) => {
  const [baseUrl, setBaseUrl] = useState(snapshot.delta.baseUrl);
  const [apiKey, setApiKey] = useState('');
  const [apiSecret, setApiSecret] = useState('');
  const [accountLabel, setAccountLabel] = useState(snapshot.delta.accountLabel);

  const [strategy, setStrategy] = useState(snapshot.strategy);
  const [risk, setRisk] = useState(snapshot.risk);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) {
      setBaseUrl(snapshot.delta.baseUrl);
      setAccountLabel(snapshot.delta.accountLabel);
      setStrategy(snapshot.strategy);
      setRisk(snapshot.risk);
    }
  }, [open, snapshot.delta.baseUrl, snapshot.delta.accountLabel, snapshot.strategy, snapshot.risk]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const payload: Parameters<SettingsDrawerProps['onSave']>[0] = {
        strategy,
        risk,
      };
      if (apiKey.trim() || apiSecret.trim() || baseUrl !== snapshot.delta.baseUrl) {
        payload.delta = { baseUrl, apiKey, apiSecret, accountLabel };
      }
      await onSave(payload);
      setApiKey('');
      setApiSecret('');
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="bento-cell p-3 mb-2 border-sky-400/30">
      <div className="flex items-center justify-between pb-2 mb-2.5 border-b border-sky-400/12">
        <div>
          <h3 className="text-[13px] font-semibold text-slate-100">
            Desk Settings — Delta Exchange Perpetual Futures BUY-ONLY, Leverage &amp; AEGIS Risk
          </h3>
          <p className="text-[11px] text-slate-400">
            Zero Simulation · Strictly Perpetual Futures BUY (LONG) only (Options &amp; Shorts disabled). API keys stay strictly in server memory.
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="p-1 text-slate-400 hover:text-slate-100 rounded cursor-pointer"
          aria-label="Close Settings"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <form onSubmit={handleSubmit} className="grid grid-cols-1 lg:grid-cols-3 gap-3 text-[11.5px]">
        {/* Delta Exchange Auth */}
        <div className="bg-[#060c1b] border border-sky-400/12 rounded-md p-2.5 space-y-2">
          <div className="text-[12px] font-semibold text-sky-300">
            Delta Exchange API Auth (HMAC-SHA256)
          </div>
          <label className="block space-y-1">
            <span className="text-slate-400">Delta REST Base URL (Allowlisted)</span>
            <input
              type="url"
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder="https://api.india.delta.exchange"
              className="w-full bg-[#040814] border border-sky-400/20 rounded px-2 py-1 font-mono text-slate-100 focus:border-sky-400 focus:outline-none"
            />
          </label>
          <label className="block space-y-1">
            <span className="text-slate-400">API Key (Server-side only)</span>
            <input
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={snapshot.delta.authenticated ? '•••••••• (Authenticated)' : 'Enter Delta API Key'}
              className="w-full bg-[#040814] border border-sky-400/20 rounded px-2 py-1 font-mono text-slate-100 focus:border-sky-400 focus:outline-none"
            />
          </label>
          <label className="block space-y-1">
            <span className="text-slate-400">API Secret (HMAC-SHA256 Signing)</span>
            <input
              type="password"
              value={apiSecret}
              onChange={(e) => setApiSecret(e.target.value)}
              placeholder="Paste Delta Exchange API Secret"
              className="w-full bg-[#040814] border border-sky-400/20 rounded px-2 py-1 font-mono text-slate-100 focus:border-sky-400 focus:outline-none"
            />
          </label>
          <label className="block space-y-1">
            <span className="text-slate-400">Account Label</span>
            <input
              type="text"
              value={accountLabel}
              onChange={(e) => setAccountLabel(e.target.value)}
              className="w-full bg-[#040814] border border-sky-400/20 rounded px-2 py-1 text-slate-100 focus:border-sky-400 focus:outline-none"
            />
          </label>
        </div>

        {/* Perpetual Futures BUY-ONLY Execution Strategy */}
        <div className="bg-[#060c1b] border border-sky-400/12 rounded-md p-2.5 space-y-2">
          <div className="text-[12px] font-semibold text-violet-300">
            Perpetual Futures BUY-ONLY Strategy
          </div>
          <div className="grid grid-cols-2 gap-2">
            <label className="block space-y-1">
              <span className="text-slate-400">Mode</span>
              <select
                value={strategy.executionMode}
                onChange={(e) =>
                  setStrategy({
                    ...strategy,
                    executionMode: e.target.value === 'LIVE' ? 'LIVE' : 'PAPER',
                  })
                }
                className="w-full bg-[#040814] border border-sky-400/20 rounded px-2 py-1 text-slate-100 focus:border-sky-400 focus:outline-none"
              >
                <option value="PAPER">PAPER (Real Feed)</option>
                <option value="LIVE">LIVE (Delta Perp BUY)</option>
              </select>
            </label>
            <label className="block space-y-1">
              <span className="text-slate-400">Min Conviction</span>
              <input
                type="number"
                step="0.1"
                min={4}
                max={9.5}
                value={strategy.minConvictionScore}
                onChange={(e) =>
                  setStrategy({ ...strategy, minConvictionScore: Number(e.target.value) })
                }
                className="w-full bg-[#040814] border border-sky-400/20 rounded px-2 py-1 font-mono text-slate-100"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-slate-400">Leverage (1x–25x)</span>
              <input
                type="number"
                min={1}
                max={25}
                value={strategy.leverage}
                onChange={(e) =>
                  setStrategy({ ...strategy, leverage: Number(e.target.value) })
                }
                className="w-full bg-[#040814] border border-sky-400/20 rounded px-2 py-1 font-mono text-slate-100"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-slate-400">Margin Alloc %</span>
              <input
                type="number"
                min={20}
                max={95}
                value={strategy.marginAllocPct}
                onChange={(e) =>
                  setStrategy({ ...strategy, marginAllocPct: Number(e.target.value) })
                }
                className="w-full bg-[#040814] border border-sky-400/20 rounded px-2 py-1 font-mono text-slate-100"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-slate-400">Fixed SL (ROE %)</span>
              <input
                type="number"
                min={3}
                max={40}
                value={strategy.fixedSlPct}
                onChange={(e) =>
                  setStrategy({ ...strategy, fixedSlPct: Number(e.target.value) })
                }
                className="w-full bg-[#040814] border border-sky-400/20 rounded px-2 py-1 font-mono text-slate-100"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-slate-400">Target (ROE %)</span>
              <input
                type="number"
                min={5}
                max={100}
                value={strategy.targetPct}
                onChange={(e) =>
                  setStrategy({ ...strategy, targetPct: Number(e.target.value) })
                }
                className="w-full bg-[#040814] border border-sky-400/20 rounded px-2 py-1 font-mono text-slate-100"
              />
            </label>
          </div>

          <div className="flex items-center justify-between pt-1">
            <label className="inline-flex items-center gap-1.5 text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={strategy.autoExecute}
                onChange={(e) =>
                  setStrategy({ ...strategy, autoExecute: e.target.checked })
                }
                className="accent-sky-400"
              />
              Auto-Buy Futures
            </label>
            <label className="inline-flex items-center gap-1.5 text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={strategy.blockDeadCatBounce}
                onChange={(e) =>
                  setStrategy({ ...strategy, blockDeadCatBounce: e.target.checked })
                }
                className="accent-sky-400"
              />
              Block Dead-Cat Traps
            </label>
          </div>
        </div>

        {/* AEGIS Risk Guardian */}
        <div className="bg-[#060c1b] border border-sky-400/12 rounded-md p-2.5 flex flex-col justify-between space-y-2">
          <div className="space-y-2">
            <div className="text-[12px] font-semibold text-emerald-300">
              AEGIS Risk Guardian (INR Capital)
            </div>
            <div className="grid grid-cols-2 gap-2">
              <label className="block space-y-1">
                <span className="text-slate-400">Capital (₹)</span>
                <input
                  type="number"
                  min={500}
                  step={500}
                  value={risk.startingCapital}
                  onChange={(e) =>
                    setRisk({ ...risk, startingCapital: Number(e.target.value) })
                  }
                  className="w-full bg-[#040814] border border-sky-400/20 rounded px-2 py-1 font-mono text-slate-100"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-slate-400">Daily Loss Cap (₹)</span>
                <input
                  type="number"
                  min={100}
                  step={100}
                  value={risk.dailyLossLimitInr}
                  onChange={(e) =>
                    setRisk({ ...risk, dailyLossLimitInr: Number(e.target.value) })
                  }
                  className="w-full bg-[#040814] border border-sky-400/20 rounded px-2 py-1 font-mono text-slate-100"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-slate-400">Max Trades / Day</span>
                <input
                  type="number"
                  min={1}
                  max={50}
                  value={risk.maxTradesPerDay}
                  onChange={(e) =>
                    setRisk({ ...risk, maxTradesPerDay: Number(e.target.value) })
                  }
                  className="w-full bg-[#040814] border border-sky-400/20 rounded px-2 py-1 font-mono text-slate-100"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-slate-400">Max Loss Streak</span>
                <input
                  type="number"
                  min={1}
                  max={10}
                  value={risk.maxConsecutiveLosses}
                  onChange={(e) =>
                    setRisk({ ...risk, maxConsecutiveLosses: Number(e.target.value) })
                  }
                  className="w-full bg-[#040814] border border-sky-400/20 rounded px-2 py-1 font-mono text-slate-100"
                />
              </label>
              <label className="block space-y-1 col-span-2">
                <span className="text-slate-400">Cooldown After Loss (sec)</span>
                <input
                  type="number"
                  min={0}
                  max={1800}
                  value={risk.cooldownAfterLossSec}
                  onChange={(e) =>
                    setRisk({ ...risk, cooldownAfterLossSec: Number(e.target.value) })
                  }
                  className="w-full bg-[#040814] border border-sky-400/20 rounded px-2 py-1 font-mono text-slate-100"
                />
              </label>
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 rounded border border-sky-400/20 text-slate-300 hover:text-slate-100 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold disabled:opacity-50 cursor-pointer"
            >
              <Save className="w-3.5 h-3.5" />
              {saving ? 'Saving...' : 'Save & Authenticate'}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
};
