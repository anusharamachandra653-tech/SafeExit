'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import MapView from './MapView.js';
import { haversine, lineLength, pointAlong, projectOnLine } from '../lib/geo.js';
import { postJson } from '../lib/client/api.js';
import { MODE_ICON, formatDist, formatMin } from '../lib/client/presets.js';

const ARRIVE_M = 75;
const OFF_ROUTE_M = 80;

export default function TrackingScreen({ route, origin, dest, onArrive, onEnd, onReplan }) {
  // ---- static route model -------------------------------------------------
  const model = useMemo(() => {
    const geometry = route.legs.flatMap((l) => l.coords);
    let dist = 0;
    let time = 0;
    const legs = route.legs.map((l) => {
      const len = l.coords.length > 1 ? lineLength(l.coords) : 0;
      const leg = { ...l, len, startDist: dist, startTime: time, seconds: l.durationMin * 60 };
      dist += len;
      time += leg.seconds;
      return leg;
    });
    const steps = (route.steps || [])
      .filter((s) => s.location)
      .map((s) => ({ ...s, along: projectOnLine(s.location, geometry).along }));
    return { geometry, legs, totalDist: dist, totalTime: time, steps };
  }, [route]);

  const geoSupported = typeof navigator !== 'undefined' && 'geolocation' in navigator;
  const [mode, setMode] = useState(geoSupported ? 'gps' : 'sim');
  const [speed, setSpeed] = useState(20);
  const [pos, setPos] = useState(null);
  const [gpsError, setGpsError] = useState('');
  const [simTime, setSimTime] = useState(0);
  const [offCount, setOffCount] = useState(0);
  const [advisories, setAdvisories] = useState([]);
  const [lastCheck, setLastCheck] = useState(null);
  const [arrived, setArrived] = useState(false);
  const [follow, setFollow] = useState(true);
  const startedAt = useRef(Date.now());

  // ---- position sources ---------------------------------------------------
  useEffect(() => {
    if (mode !== 'gps' || !geoSupported) return;
    setGpsError('');
    const id = navigator.geolocation.watchPosition(
      (p) => setPos({ lat: p.coords.latitude, lon: p.coords.longitude, accuracy: p.coords.accuracy, t: Date.now() }),
      (e) => setGpsError(e.code === 1 ? 'Location permission denied. Allow it in browser settings, or use Simulate.' : 'Waiting for GPS signal…'),
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 },
    );
    return () => navigator.geolocation.clearWatch(id);
  }, [mode, geoSupported]);

  useEffect(() => {
    if (mode !== 'sim' || arrived) return;
    const id = setInterval(() => setSimTime((t) => Math.min(model.totalTime, t + 0.5 * speed)), 500);
    return () => clearInterval(id);
  }, [mode, speed, arrived, model.totalTime]);

  // ---- progress -----------------------------------------------------------
  const progress = useMemo(() => {
    if (mode === 'sim') {
      const leg = [...model.legs].reverse().find((l) => simTime >= l.startTime) || model.legs[0];
      const frac = leg.seconds ? Math.min(1, (simTime - leg.startTime) / leg.seconds) : 1;
      const p = leg.len ? pointAlong(leg.coords, frac * leg.len) : leg.coords[0];
      return { point: { lat: p[0], lon: p[1] }, along: leg.startDist + frac * leg.len, leg, frac, off: 0 };
    }
    if (!pos) return null;
    const proj = projectOnLine([pos.lat, pos.lon], model.geometry);
    const leg =
      model.legs.find((l) => l.len > 0 && proj.along >= l.startDist && proj.along <= l.startDist + l.len) || model.legs[model.legs.length - 1];
    const frac = leg.len ? Math.min(1, Math.max(0, (proj.along - leg.startDist) / leg.len)) : 0;
    return { point: pos, along: proj.along, leg, frac, off: proj.distance };
  }, [mode, simTime, pos, model]);

  const remainingMin = useMemo(() => {
    if (!progress) return route.durationMin;
    let secs = 0;
    for (const l of model.legs) {
      if (l.startTime > progress.leg.startTime) secs += l.seconds;
    }
    secs += progress.leg.seconds * (1 - progress.frac);
    return secs / 60;
  }, [progress, model, route.durationMin]);

  const nextStep = progress ? model.steps.find((s) => s.along > progress.along + 10) : model.steps[0];

  // Off-route detection (GPS only, while walking or biking).
  useEffect(() => {
    if (mode !== 'gps' || !progress) return;
    const exposed = progress.leg.type === 'walk' || progress.leg.type === 'bike';
    setOffCount((c) => (exposed && progress.off > OFF_ROUTE_M ? c + 1 : 0));
  }, [progress, mode]);

  // Arrival.
  useEffect(() => {
    if (arrived || !progress) return;
    const d = haversine([progress.point.lat, progress.point.lon], [dest.lat, dest.lon]);
    if (d < ARRIVE_M || (mode === 'sim' && simTime >= model.totalTime)) setArrived(true);
  }, [progress, arrived, dest, mode, simTime, model.totalTime]);

  // Periodic safety check-ins with the agents' live data.
  const latest = useRef(null);
  latest.current = progress;
  useEffect(() => {
    let stopped = false;
    async function check() {
      const p = latest.current;
      if (!p || stopped) return;
      try {
        const r = await postJson('/api/track', { lat: p.point.lat, lon: p.point.lon, legType: p.leg.type });
        if (stopped) return;
        setLastCheck(new Date(r.checkedAt));
        setAdvisories((prev) => {
          const seen = new Set(prev.map((a) => a.text));
          const fresh = r.advisories.filter((a) => !seen.has(a.text)).map((a) => ({ ...a, at: Date.now() }));
          return [...fresh, ...prev].slice(0, 8);
        });
      } catch {
        /* keep the trip going; check-ins are best-effort */
      }
    }
    const first = setTimeout(check, 1500);
    const id = setInterval(check, mode === 'sim' ? 45000 : 120000);
    return () => {
      stopped = true;
      clearTimeout(first);
      clearInterval(id);
    };
  }, [mode]);

  // Keep the screen awake during the trip where supported.
  useEffect(() => {
    let lock = null;
    if ('wakeLock' in navigator) navigator.wakeLock.request('screen').then((l) => (lock = l)).catch(() => {});
    return () => lock?.release?.();
  }, []);

  async function shareEta() {
    const eta = new Date(Date.now() + remainingMin * 60000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    const text = `I'm on my way to ${dest.name} (${route.label}). ETA ${eta}. Sent from SafeExit.`;
    try {
      if (navigator.share) await navigator.share({ title: 'My SafeExit trip', text });
      else {
        await navigator.clipboard.writeText(text);
        alertLike('ETA copied. Paste it to a friend.');
      }
    } catch {
      /* user cancelled */
    }
  }
  const [toast, setToast] = useState('');
  function alertLike(msg) {
    setToast(msg);
    setTimeout(() => setToast(''), 2500);
  }

  const pct = progress ? Math.round((progress.along / Math.max(1, model.totalDist)) * 100) : 0;
  const elapsed = Math.round((Date.now() - startedAt.current) / 60000);

  return (
    <div className="screen tracking">
      <header className="top">
        <div className="grow">
          <div className="brand small">
            {MODE_ICON[route.mode]} {route.label}
          </div>
          <div className="sub">
            {arrived ? 'Arrived' : `${formatMin(remainingMin)} left · ${pct}%`} · {mode === 'sim' ? 'Simulated movement' : 'Live GPS'}
          </div>
        </div>
        <a className="sos" href="tel:911">911</a>
      </header>

      <MapView
        routes={[route]}
        selectedId={route.id}
        position={progress ? { ...progress.point, accuracy: mode === 'gps' ? pos?.accuracy : null } : null}
        follow={follow}
        fitKey={route.id}
        height={300}
        markers={[
          { lat: origin.lat, lon: origin.lon, label: 'Start', color: '#5EE6B8' },
          { lat: dest.lat, lon: dest.lon, label: 'Destination', color: '#FF8FB1' },
        ]}
      />

      <div className="progress"><div style={{ width: `${pct}%` }} /></div>

      {arrived ? (
        <div className="card rec">
          <h2>You&apos;ve arrived 🎉</h2>
          <p>Tell SafeExit how it went so the agents can learn your preferences.</p>
          <button className="primary" onClick={() => onArrive({ elapsedMin: elapsed })}>Give feedback</button>
        </div>
      ) : (
        <div className="card">
          <div className="hint">Now</div>
          <strong>{progress ? progress.leg.label : 'Locating you…'}</strong>
          {nextStep && (
            <p className="next">
              Next: {nextStep.text}
              {progress && ` in ${formatDist(Math.max(0, nextStep.along - progress.along))}`}
            </p>
          )}
          {gpsError && mode === 'gps' && <p className="hint warn">{gpsError}</p>}
          {offCount >= 2 && progress && (
            <div className="alert">
              You&apos;re about {Math.round(progress.off)} m off the planned route.
              <button className="chip" onClick={() => onReplan({ name: 'My location', lat: progress.point.lat, lon: progress.point.lon })}>
                Re-plan from here
              </button>
            </div>
          )}
        </div>
      )}

      <div className="card">
        <div className="row-between">
          <strong>Live safety check-ins</strong>
          <span className="hint">{lastCheck ? `checked ${lastCheck.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : 'starting…'}</span>
        </div>
        {advisories.length === 0 && <p className="hint">No advisories yet.</p>}
        {advisories.map((a, i) => (
          <p key={i} className={a.level === 'warn' ? 'adv warn' : 'adv'}>
            {a.level === 'warn' ? '⚠︎' : 'ℹ︎'} {a.text}
          </p>
        ))}
      </div>

      <div className="card subtle">
        <div className="seg">
          <button className={mode === 'gps' ? 'on' : ''} disabled={!geoSupported} onClick={() => setMode('gps')}>Live GPS</button>
          <button className={mode === 'sim' ? 'on' : ''} onClick={() => setMode('sim')}>Simulate</button>
        </div>
        {mode === 'sim' && (
          <div className="seg small">
            {[5, 20, 60].map((s) => (
              <button key={s} className={speed === s ? 'on' : ''} onClick={() => setSpeed(s)}>{s}×</button>
            ))}
          </div>
        )}
        <label className="check">
          <input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} /> Follow my position
        </label>
        <p className="hint">Simulate moves along the route faster than real time, for demos. Live GPS works while this page stays open.</p>
      </div>

      {toast && <div className="toast">{toast}</div>}

      <div className="bottom-bar two">
        <button className="ghost" onClick={shareEta}>Share ETA</button>
        <button className="ghost" onClick={() => onEnd({ elapsedMin: elapsed, arrived })}>End trip</button>
      </div>
    </div>
  );
}
