'use client';

import { useState } from 'react';
import { FACTOR_LABEL } from '../lib/client/presets.js';

const MATTERED = [
  ['lighting', 'Lighting'],
  ['crowd', 'People around'],
  ['crime', 'Area incidents'],
  ['weather', 'Weather'],
  ['speed', 'Speed'],
  ['cost', 'Cost'],
];

const TRADEOFFS = [
  ['right', 'About right'],
  ['too_slow', 'Too slow'],
  ['too_expensive', 'Too expensive'],
  ['felt_unsafe', 'Should have been safer'],
];

export default function FeedbackScreen({ route, recommendedLabel, onSubmit, onSkip, learned, onDone, busy, error }) {
  // Nothing is pre-selected: every answer must come from the rider, so the learning isn't biased.
  const [rating, setRating] = useState(0);
  const [followed, setFollowed] = useState(null);
  const [tradeoff, setTradeoff] = useState(null);
  const [mattered, setMattered] = useState([]);
  const [comment, setComment] = useState('');
  const missing = [!rating && 'safety rating', !followed && 'whether you followed the recommendation', !tradeoff && 'the trade-off'].filter(Boolean);

  if (learned) {
    return (
      <div className="screen">
        <header className="top">
          <div>
            <div className="brand">What SafeExit learned</div>
            <div className="sub">
              {learned.stored ? `Saved (${learned.storage === 'redis' ? 'cloud' : 'server memory'})` : 'Saved on this device only'}
            </div>
          </div>
        </header>
        <div className="card">
          {learned.changes.length ? (
            <ul className="why">{learned.changes.map((c, i) => <li key={i}>{c}</li>)}</ul>
          ) : (
            <p>No change needed: this trip matched your current preferences.</p>
          )}
        </div>
        <div className="card">
          <strong>Your factor weights now</strong>
          {Object.entries(learned.profile.weights).map(([k, v]) => (
            <div key={k} className="risk">
              <span>{FACTOR_LABEL[k]}</span>
              <div className="bar"><div className="fill low" style={{ width: `${Math.round(v * 100)}%` }} /></div>
              <em>{Math.round(v * 100)}%</em>
            </div>
          ))}
          {Object.keys(learned.profile.modeAffinity || {}).length > 0 && (
            <p className="hint">
              Mode preferences:{' '}
              {Object.entries(learned.profile.modeAffinity)
                .map(([m, v]) => `${m} ${v > 0 ? '+' : ''}${Math.round(v * 100)}`)
                .join(' · ')}
            </p>
          )}
          <p className="hint">
            Baseline balance: {Math.round(learned.profile.safetyPriority * 100)}% safety / {Math.round((1 - learned.profile.safetyPriority) * 100)}% speed & cost
            (adjusted per trip for conditions). The orchestrator also reads your last few trip notes on the next plan.
          </p>
        </div>
        <div className="bottom-bar">
          <button className="primary" onClick={onDone}>Plan another trip</button>
        </div>
      </div>
    );
  }

  const toggle = (k) => setMattered((m) => (m.includes(k) ? m.filter((x) => x !== k) : [...m, k]));

  return (
    <div className="screen">
      <header className="top">
        <div>
          <div className="brand">How was the trip?</div>
          <div className="sub">{route.label}</div>
        </div>
      </header>

      <div className="card">
        <label>How safe did you feel? *</label>
        <div className="stars">
          {[1, 2, 3, 4, 5].map((n) => (
            <button key={n} className={rating >= n ? 'on' : ''} onClick={() => setRating(n)} aria-label={`${n} of 5`}>
              ★
            </button>
          ))}
        </div>

        <label>Did you take the recommended option{recommendedLabel ? ` (${recommendedLabel})` : ''}? *</label>
        <div className="seg">
          <button className={followed === 'yes' ? 'on' : ''} onClick={() => setFollowed('yes')}>Yes</button>
          <button className={followed === 'no' ? 'on' : ''} onClick={() => setFollowed('no')}>No</button>
        </div>

        <label>The trade-off was… *</label>
        <div className="chips">
          {TRADEOFFS.map(([k, l]) => (
            <button key={k} className={`chip ${tradeoff === k ? 'on' : ''}`} onClick={() => setTradeoff(k)}>{l}</button>
          ))}
        </div>

        <label>What mattered most? (pick any)</label>
        <div className="chips">
          {MATTERED.map(([k, l]) => (
            <button key={k} className={`chip ${mattered.includes(k) ? 'on' : ''}`} onClick={() => toggle(k)}>{l}</button>
          ))}
        </div>

        <label>Anything else? (optional)</label>
        <textarea value={comment} maxLength={300} onChange={(e) => setComment(e.target.value)} placeholder="e.g. the bridge path felt empty" />
      </div>

      {missing.length > 0 && <p className="hint">Still needed: {missing.join(', ')}.</p>}
      {error && <div className="alert">{error}</div>}

      <div className="bottom-bar two">
        <button className="ghost" onClick={onSkip}>Skip</button>
        <button
          className="primary"
          disabled={missing.length > 0 || busy}
          onClick={() => onSubmit({ safetyRating: rating, followed, tradeoff, mattered, comment })}
        >
          {busy ? 'Learning…' : 'Submit'}
        </button>
      </div>
    </div>
  );
}
