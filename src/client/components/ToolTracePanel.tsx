import React, { useState } from 'react';
import { ChevronDown, ChevronRight, ShieldAlert, Wrench, CheckCircle2 } from 'lucide-react';
import type { ToolTrace } from '../api';

export const ToolTracePanel: React.FC<{ traces: ToolTrace[] }> = ({ traces }) => {
  const [openIdx, setOpenIdx] = useState<number | null>(null);
  if (!traces || traces.length === 0) return null;

  return (
    <div className="mb-2 space-y-1.5">
      <div className="flex flex-wrap gap-1.5">
        {traces.map((t, i) => {
          const isOpen = openIdx === i;
          return (
            <button
              key={`${t.tool}-${i}`}
              onClick={() => setOpenIdx(isOpen ? null : i)}
              className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium font-mono border transition cursor-pointer ${
                t.blocked
                  ? 'bg-rose-50 border-rose-200 text-rose-700 hover:bg-rose-100'
                  : 'bg-zinc-50 border-zinc-200 text-zinc-700 hover:bg-zinc-100'
              }`}
            >
              {t.blocked ? (
                <ShieldAlert className="w-3 h-3 text-rose-600" />
              ) : (
                <Wrench className="w-3 h-3 text-orange-500" />
              )}
              <span>{t.tool}</span>
              <span className="text-[10px] opacity-60">{t.duration_ms}ms</span>
              {isOpen ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
            </button>
          );
        })}
      </div>

      {openIdx !== null && traces[openIdx] && (
        <div className="rounded-xl border border-zinc-200 bg-zinc-950 text-zinc-100 p-3 text-[11px] font-mono overflow-x-auto shadow-sm">
          <div className="flex items-center justify-between mb-1.5">
            <span className="text-orange-400 font-semibold flex items-center gap-1.5">
              {traces[openIdx].blocked ? (
                <ShieldAlert className="w-3.5 h-3.5 text-rose-400" />
              ) : (
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
              )}
              MCP call: {traces[openIdx].tool}
            </span>
            <span className="text-zinc-400">{traces[openIdx].duration_ms}ms</span>
          </div>
          <div className="text-zinc-400 mb-1">args:</div>
          <pre className="text-sky-300 mb-2 whitespace-pre-wrap break-words max-h-28 overflow-y-auto">
            {JSON.stringify(traces[openIdx].args, null, 2)}
          </pre>
          <div className="text-zinc-400 mb-1">result:</div>
          <pre className="text-emerald-300 whitespace-pre-wrap break-words max-h-48 overflow-y-auto">
            {JSON.stringify(traces[openIdx].result, null, 2)}
          </pre>
        </div>
      )}
    </div>
  );
};
