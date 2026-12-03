'use client';

import DataTable from './DataTable.js';

const AGENTS = [
  { id: 'weather', name: 'Weather Agent', what: 'Forecast + NWS alerts' },
  { id: 'crime', name: 'Crime Agent', what: 'NYPD reported incidents near each path' },
  { id: 'lighting', name: 'Lighting Agent', what: 'Darkness, lit streets, light outages' },
  { id: 'crowd', name: 'Crowd Agent', what: 'Open businesses & station activity' },
];

const STATUS_TEXT = { live: 'Live data', estimated: 'Estimated', partial: 'Partial data', unavailable: 'Unavailable' };

export default function AnalyzingScreen({ progress, onCancel }) {
  const { stage, message, agents = {}, candidates = [], conditions, policy } = progress;
  const orchestrating = stage === 'orchestrator';
  return (
    <div className="screen">
      <header className="top">
        <div>
          <div className="brand">Analyzing your trip</div>
          <div className="sub">{message || 'Starting…'}</div>
        </div>
      </header>

      <div className="card">
        <div className={`agent-row ${candidates.length ? 'done' : 'running'}`}>
          <span className="dot" />
          <div>
            <div className="agent-name">Route builder</div>
            <div className="hint">{candidates.length ? `${candidates.length} options: ${candidates.map((c) => c.label).join(', ')}` : 'OpenStreetMap routes + nearby stations'}</div>
          </div>
        </div>
        {AGENTS.map((a) => {
          const s = agents[a.id];
          const state = !s ? (stage === 'agents' ? 'running' : 'waiting') : s.done ? (s.status === 'unavailable' ? 'failed' : 'done') : 'running';
          return (
            <div key={a.id} className={`agent-row ${state}`}>
              <span className="dot" />
              <div>
                <div className="agent-name">
                  {a.name} {s?.done && <span className={`pill ${s.status}`}>{STATUS_TEXT[s.status] || s.status}</span>}
                  {s?.ms != null && <span className="ms">{(s.ms / 1000).toFixed(1)}s</span>}
                </div>
                <div className="hint">{s?.summary || a.what}</div>
                {s?.done && <DataTable rows={(s.dataUsed || []).filter((r) => r.label !== 'How it is used')} limit={3} />}
              </div>
            </div>
          );
        })}
        <div className={`agent-row ${orchestrating ? 'running' : 'waiting'}`}>
          <span className="dot" />
          <div>
            <div className="agent-name">Orchestrator Agent</div>
            <div className="hint">Weighs every report against your preferences and past feedback</div>
            {policy && policy.window !== 'none' && <div className="hint">Policy: {policy.label}{policy.overrideReason ? `. ${policy.overrideReason}` : ''}</div>}
            {conditions && (
              <div className="hint">
                Conditions: {conditions.label} ({conditions.reasons.join(', ')}) → {Math.round(conditions.effectiveSafetyPriority * 100)}% safety /{' '}
                {Math.round((1 - conditions.effectiveSafetyPriority) * 100)}% cost &amp; speed
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="bottom-bar">
        <button className="ghost" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}
