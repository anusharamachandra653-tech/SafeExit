'use client';

import { useState } from 'react';
import { FACTOR_LABEL, MODE_ICON } from '../lib/client/presets.js';

const MODES = [
  ['walk', 'Walking'],
  ['bike', 'Bike share'],
  ['rideshare', 'Rideshare'],
  ['subway', 'Subway'],
  ['tram', 'Tram'],
  ['ferry', 'Ferry'],
  ['bus', 'Bus'],
];

export default function PrefsSheet({ profile, onSave, onClose, onReset, user, onLogout }) {
  const [p, setP] = useState(profile);
  const set = (k, v) => setP((x) => ({ ...x, [k]: v }));
  const toggleMode = (m) => set('avoidModes', p.avoidModes.includes(m) ? p.avoidModes.filter((x) => x !== m) : [...p.avoidModes, m]);

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" onClick={(e) => e.stopPropagation()}>
        <div className="grabber" />
        <h2>Preferences</h2>
        {user && (
          <div className="row-between account-row">
            <span className="hint">
              Signed in as <strong>{user.name}</strong> ({user.email})
            </span>
            <button className="link" onClick={onLogout}>Log out</button>
          </div>
        )}

        <label>
          Safety vs speed & cost: <strong>{Math.round(p.safetyPriority * 100)}% safety</strong>
        </label>
        <input type="range" min="0.35" max="0.95" step="0.05" value={p.safetyPriority} onChange={(e) => set('safetyPriority', Number(e.target.value))} />

        <label>Max budget per trip (USD)</label>
        <input
          type="number"
          min="0"
          step="1"
          placeholder="No limit"
          value={p.budget ?? ''}
          onChange={(e) => set('budget', e.target.value === '' ? null : Number(e.target.value))}
        />

        <label>Never suggest</label>
        <div className="chips">
          {MODES.map(([k, l]) => (
            <button key={k} className={`chip ${p.avoidModes.includes(k) ? 'on warn' : ''}`} onClick={() => toggleMode(k)}>
              {MODE_ICON[k]} {l}
            </button>
          ))}
        </div>

        <label>Learned factor weights</label>
        {Object.entries(p.weights).map(([k, v]) => (
          <div key={k} className="risk">
            <span>{FACTOR_LABEL[k]}</span>
            <div className="bar"><div className="fill low" style={{ width: `${Math.round(v * 100)}%` }} /></div>
            <em>{Math.round(v * 100)}%</em>
          </div>
        ))}
        <p className="hint">These adjust automatically from your trip feedback ({p.trips} trip{p.trips === 1 ? '' : 's'} so far).</p>

        <div className="bottom-bar two static">
          <button className="ghost" onClick={() => { const r = onReset(); setP(r); }}>Reset learning</button>
          <button className="primary" onClick={() => onSave(p)}>Save</button>
        </div>
      </div>
    </div>
  );
}
