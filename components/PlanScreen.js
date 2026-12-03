'use client';

import { useEffect, useRef, useState } from 'react';
import { DEMO_TRIP } from '../lib/client/presets.js';

function PlaceInput({ label, value, onChange, allowGps }) {
  const [text, setText] = useState(value?.name || '');
  const [results, setResults] = useState([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const timer = useRef(null);

  useEffect(() => setText(value?.name || ''), [value]);

  function search(q) {
    setText(q);
    setErr('');
    clearTimeout(timer.current);
    if (q.trim().length < 3) return setResults([]);
    timer.current = setTimeout(async () => {
      setBusy(true);
      try {
        const res = await fetch(`/api/geocode?q=${encodeURIComponent(q)}`);
        const data = await res.json();
        setResults(data.results || []);
        if (data.error) setErr(data.error);
      } catch {
        setErr('Search unavailable');
      } finally {
        setBusy(false);
      }
    }, 450); // debounce (Nominatim allows ~1 request/second)
  }

  function useGps() {
    if (!navigator.geolocation) return setErr('Location is not available in this browser.');
    setBusy(true);
    navigator.geolocation.getCurrentPosition(
      (p) => {
        setBusy(false);
        onChange({ name: 'My location', lat: p.coords.latitude, lon: p.coords.longitude });
      },
      (e) => {
        setBusy(false);
        setErr(e.code === 1 ? 'Location permission denied.' : 'Could not get your location.');
      },
      { enableHighAccuracy: true, timeout: 15000 },
    );
  }

  return (
    <div className="field">
      <label>{label}</label>
      <div className="input-row">
        <input value={text} placeholder="Search an address or place in NYC" onChange={(e) => search(e.target.value)} />
        {allowGps && (
          <button className="icon-btn" type="button" onClick={useGps} title="Use my location">
            ◎
          </button>
        )}
      </div>
      {busy && <div className="hint">Searching…</div>}
      {err && <div className="hint warn">{err}</div>}
      {results.length > 0 && (
        <ul className="suggestions">
          {results.map((r) => (
            <li key={`${r.lat},${r.lon}`}>
              <button
                type="button"
                onClick={() => {
                  onChange({ name: r.name, lat: r.lat, lon: r.lon });
                  setResults([]);
                }}
              >
                {r.full}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function toLocalInput(d) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export default function PlanScreen({ origin, dest, setOrigin, setDest, departure, setDeparture, onPlan, onPrefs, onInfo, profile, error, user }) {
  const [custom, setCustom] = useState(Boolean(departure));
  const ready = origin && dest;

  return (
    <div className="screen">
      <header className="top">
        <div>
          <div className="brand">SafeExit</div>
          <div className="sub">{user?.name ? `Hi ${user.name.split(' ')[0]}, where to?` : 'Safest sensible way across NYC'}</div>
        </div>
        <div className="chips">
          <button className="chip" onClick={onInfo}>Data</button>
          <button className="chip" onClick={onPrefs}>Preferences</button>
        </div>
      </header>

      <button
        className="demo-card"
        onClick={() => {
          setOrigin(DEMO_TRIP.origin);
          setDest(DEMO_TRIP.dest);
        }}
      >
        <span className="demo-tag">Demo trip</span>
        Cornell Tech → Trader Joe&apos;s (405 E 59th St)
      </button>

      <div className="card">
        <PlaceInput label="From" value={origin} onChange={setOrigin} allowGps />
        <button
          className="swap"
          type="button"
          onClick={() => {
            setOrigin(dest);
            setDest(origin);
          }}
          disabled={!origin && !dest}
        >
          ⇅ Swap
        </button>
        <PlaceInput label="To" value={dest} onChange={setDest} />

        <div className="field">
          <label>Departure</label>
          <div className="seg">
            <button className={!custom ? 'on' : ''} onClick={() => { setCustom(false); setDeparture(null); }}>Leave now</button>
            <button className={custom ? 'on' : ''} onClick={() => { setCustom(true); setDeparture(departure || toLocalInput(new Date(Date.now() + 3600e3))); }}>
              Leave at…
            </button>
          </div>
          {custom && (
            <>
              <input type="datetime-local" value={departure || ''} onChange={(e) => setDeparture(e.target.value)} />
              <div className="hint">Within the next ~40 hours (weather forecast limit). Try 11:30 PM to see night-time behavior.</div>
            </>
          )}
        </div>
      </div>

      <div className="card subtle">
        <div className="row-between">
          <span>Your baseline balance</span>
          <strong>
            {Math.round(profile.safetyPriority * 100)}% safety · {Math.round((1 - profile.safetyPriority) * 100)}% speed/cost
          </strong>
        </div>
        <div className="hint">Adjusted per trip: lower on clear days, higher at night or in bad weather.</div>
        {profile.budget != null && <div className="hint">Budget: up to ${profile.budget}</div>}
        {profile.trips > 0 && <div className="hint">Learned from {profile.trips} trip{profile.trips > 1 ? 's' : ''}.</div>}
      </div>

      {error && <div className="alert">{error}</div>}

      <div className="bottom-bar">
        <button className="primary" disabled={!ready} onClick={onPlan}>
          Find my safest option
        </button>
      </div>
    </div>
  );
}
