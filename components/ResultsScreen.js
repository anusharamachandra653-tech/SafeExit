'use client';

import { useState } from 'react';
import MapView from './MapView.js';
import DataTable from './DataTable.js';
import DataInfoSheet from './DataInfoSheet.js';
import { FACTOR_LABEL, MODE_ICON, formatCost, formatMin } from '../lib/client/presets.js';

const STATUS_TEXT = { live: 'Live', estimated: 'Estimated', partial: 'Partial', unavailable: 'Unavailable' };

function RiskBars({ factors }) {
  return (
    <div className="risk-bars">
      {Object.entries(FACTOR_LABEL).map(([k, label]) => {
        const v = factors?.[k];
        return (
          <div key={k} className="risk">
            <span>{label}</span>
            <div className="bar">
              <div className={`fill ${v == null ? 'na' : v < 25 ? 'low' : v < 55 ? 'mid' : 'high'}`} style={{ width: `${v == null ? 100 : Math.max(4, v)}%` }} />
            </div>
            <em>{v == null ? 'n/a' : v}</em>
          </div>
        );
      })}
    </div>
  );
}

export default function ResultsScreen({ result, origin, dest, selectedId, setSelectedId, onStart, onBack }) {
  const [openAgent, setOpenAgent] = useState(null);
  const [showInfo, setShowInfo] = useState(false);
  const [showWhy, setShowWhy] = useState(false);
  const { decision, candidates, ranking, agents, conditions, policy } = result;
  const byId = Object.fromEntries(candidates.map((c) => [c.id, c]));
  const rankById = Object.fromEntries(ranking.map((r) => [r.id, r]));
  const rec = byId[decision.recommendedId];
  const selected = byId[selectedId] || rec;

  return (
    <div className="screen">
      <header className="top">
        <button className="back" onClick={onBack}>‹</button>
        <div className="grow">
          <div className="brand small">{origin.name} → {dest.name}</div>
          <div className="sub">Departure {result.departure.label} · {result.departure.band}</div>
        </div>
      </header>

      <MapView
        routes={candidates}
        selectedId={selected.id}
        onSelect={setSelectedId}
        fitKey={result.departure.iso}
        markers={[
          { lat: origin.lat, lon: origin.lon, label: 'Start', color: '#5EE6B8' },
          { lat: dest.lat, lon: dest.lon, label: 'Destination', color: '#FF8FB1' },
        ]}
      />

      {policy && policy.window !== 'none' && (
        <div className={`policy ${policy.window}`}>
          <strong>
            {policy.window === 'day' ? '🚡 ' : policy.window === 'late-night' ? '🚗 ' : '⚖︎ '}
            {policy.label}
          </strong>
          {policy.overrideReason && <span>{policy.overrideReason}</span>}
        </div>
      )}
      {conditions && (
        <div className={`conditions ${conditions.label}`}>
          <strong>
            {conditions.label === 'benign' ? '☀︎ Easy conditions' : conditions.label === 'moderate' ? '◐ Mixed conditions' : '☾ Demanding conditions'}
          </strong>
          <span>
            {conditions.reasons.join(' · ')} → weighing {Math.round(conditions.effectiveSafetyPriority * 100)}% safety, {Math.round((1 - conditions.effectiveSafetyPriority) * 100)}% cost &amp; speed
          </span>
        </div>
      )}

      <div className="card rec">
        <div className="rec-top">
          <span className="badge">Recommended</span>
          <span className={`conf ${decision.confidence}`}>{decision.confidence} confidence</span>
        </div>
        <h2>
          {MODE_ICON[rec.mode]} {decision.headline || rec.label}
        </h2>
        <div className="meta">
          {rec.label} · {formatMin(rec.durationMin)} · {formatCost(rec.cost)} · safety {rankById[rec.id]?.safetyScore}/100
        </div>
        <ul className="why">
          {decision.why.map((w, i) => <li key={i}>{w}</li>)}
        </ul>
        {decision.tradeoffs.length > 0 && (
          <div className="tradeoffs">
            <strong>Trade-off</strong>
            {decision.tradeoffs.map((t, i) => <p key={i}>{t}</p>)}
          </div>
        )}
        {decision.watchOuts.length > 0 && (
          <div className="watch">
            {decision.watchOuts.map((t, i) => <p key={i}>⚠︎ {t}</p>)}
          </div>
        )}
        {decision.deviationReason && <p className="hint">Orchestrator overrode the baseline score: {decision.deviationReason}</p>}
        <div className="decided">
          {result.decidedBy === 'claude' ? `Decided by Claude orchestrator (${result.model})` : `Rule-based decision: ${result.orchestratorError || 'Claude unavailable'}`}
        </div>
      </div>

      {result.warnings?.length > 0 && (
        <div className="card subtle warn-box">
          {result.warnings.map((w, i) => <p key={i} className="hint warn">⚠︎ {w}</p>)}
        </div>
      )}

      <div className="row-between section-row">
        <h3 className="section">All options</h3>
        <button className="link" onClick={() => setShowWhy((v) => !v)}>{showWhy ? 'Hide score breakdown' : 'Why this ranking?'}</button>
      </div>
      {showWhy && conditions && (
        <div className="card breakdown">
          <p className="hint">
            Order: within budget → allowed by the time-of-day policy ({policy?.label || 'none'}) → highest score.
          </p>
          <p className="hint">
            Score = {Math.round(conditions.effectiveSafetyPriority * 100)}% × safety + {Math.round((1 - conditions.effectiveSafetyPriority) * 100)}% × (55% time + 45% cost)
            {' '}+ learned mode preference. Your baseline is {Math.round(conditions.baseSafetyPriority * 100)}% safety; conditions ({conditions.reasons.join(', ')}) moved it to{' '}
            {Math.round(conditions.effectiveSafetyPriority * 100)}%. Risk under {conditions.comfortThreshold} counts as fully safe.
          </p>
          <table>
            <thead>
              <tr>
                <th>Option</th><th>Risk</th><th>Safety</th><th>Time</th><th>Cost</th><th>Total</th><th>Policy</th>
              </tr>
            </thead>
            <tbody>
              {ranking.map((r) => (
                <tr key={r.id} className={r.id === decision.recommendedId ? 'best' : ''}>
                  <td>{MODE_ICON[byId[r.id].mode]} {r.minutes}m · ${r.cost.toFixed(0)}</td>
                  <td>{r.safetyRisk ?? 'n/a'}</td>
                  <td>{r.safetyUtility}</td>
                  <td>{r.timeScore}</td>
                  <td>{r.costScore}</td>
                  <td>
                    <strong>{Math.round(r.total)}</strong>
                    {r.affinityBonus ? <span className="hint"> ({r.affinityBonus > 0 ? '+' : ''}{r.affinityBonus})</span> : null}
                  </td>
                  <td>{r.overBudget ? 'budget' : r.preferred ? '✓' : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {result.decidedBy === 'claude' && decision.recommendedId !== ranking[0].id && (
            <p className="hint warn">Claude picked a different option than the top score: {decision.deviationReason || 'no reason given'}</p>
          )}
          {result.decidedBy !== 'claude' && result.orchestratorError && <p className="hint">Orchestrator note: {result.orchestratorError}</p>}
        </div>
      )}
      {ranking.map((r) => {
        const c = byId[r.id];
        return (
          <button key={r.id} className={`option ${selectedId === r.id ? 'sel' : ''}`} onClick={() => setSelectedId(r.id)}>
            <div className="row-between">
              <strong>
                {MODE_ICON[c.mode]} {c.label}
                {r.id === decision.recommendedId && <span className="mini-badge">Best</span>}
                {r.overBudget && <span className="mini-badge warn">Over budget</span>}
                {r.preferred === false && !r.overBudget && <span className="mini-badge muted">{policy?.window === 'day' ? 'Night option' : 'Day option'}</span>}
              </strong>
              <span>{formatMin(c.durationMin)}</span>
            </div>
            <div className="meta">
              {formatCost(c.cost)} · safety {r.safetyScore}/100 · overall {Math.round(r.total)}
            </div>
            <RiskBars factors={r.factors} />
            {selectedId === r.id && (
              <ol className="legs">
                {c.legs.map((l, i) => (
                  <li key={i}>
                    {l.label} · {formatMin(l.durationMin)}
                    {l.approximate ? ' (estimated)' : ''}
                  </li>
                ))}
                {c.notes.map((n, i) => <li key={`n${i}`} className="hint">{n}</li>)}
              </ol>
            )}
          </button>
        );
      })}

      <div className="row-between section-row">
        <h3 className="section">Agent reports &amp; data used</h3>
        <button className="link" onClick={() => setShowInfo(true)}>How agents get data</button>
      </div>
      {agents.map((a) => (
        <div key={a.id} className="card agent-card">
          <button className="row-between plain" onClick={() => setOpenAgent(openAgent === a.id ? null : a.id)}>
            <strong>{a.name}</strong>
            <span>
              <span className={`pill ${a.status}`}>{STATUS_TEXT[a.status] || a.status}</span> {openAgent === a.id ? '▴' : '▾'}
            </span>
          </button>
          <p>{a.summary}</p>
          <DataTable rows={a.dataUsed} limit={openAgent === a.id ? undefined : 3} />
          {openAgent !== a.id && a.dataUsed?.length > 3 && (
            <button className="link" onClick={() => setOpenAgent(a.id)}>Show all data, scores &amp; sources</button>
          )}
          {openAgent === a.id && (
            <div className="agent-detail">
              <div className="hint">Risk scores from this agent:</div>
              <div className="score-list">
                {ranking.map((r) => (
                  <span key={r.id} className={r.id === selected.id ? 'on' : ''}>
                    {MODE_ICON[byId[r.id].mode]} {a.perRoute?.[r.id]?.risk ?? 'n/a'}
                  </span>
                ))}
              </div>
              <div className="hint">Findings for {selected.label}:</div>
              <ul>
                {(a.perRoute?.[selected.id]?.findings || []).map((f, i) => <li key={i}>{f}</li>)}
              </ul>
              {a.caveat && <p className="hint">Note: {a.caveat}</p>}
              {a.error && <p className="hint warn">Error: {a.error}</p>}
              <div className="sources">
                {a.sources.map((s, i) => (
                  <a key={i} href={s.url} target="_blank" rel="noreferrer" className={s.ok ? '' : 'bad'}>
                    {s.ok ? '✓' : '✕'} {s.name}
                  </a>
                ))}
              </div>
              <div className="hint">
                {a.summaryBy === 'claude' ? 'Summary written by Claude from the data above.' : 'Summary from template.'} {a.ms != null && `Took ${(a.ms / 1000).toFixed(1)}s.`}{' '}
                {a.fetchedAt && `Fetched ${new Date(a.fetchedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.`}
              </div>
            </div>
          )}
        </div>
      ))}
      <p className="disclaimer">
        SafeExit compares options using public data. Crime figures are historical reports, not predictions; crowd levels are estimates. Use your own judgment and call 911 in an emergency.
      </p>

      {showInfo && <DataInfoSheet onClose={() => setShowInfo(false)} />}

      <div className="bottom-bar">
        <button className="primary" onClick={() => onStart(selected.id)}>
          Start trip: {selected.label}
        </button>
      </div>
    </div>
  );
}
