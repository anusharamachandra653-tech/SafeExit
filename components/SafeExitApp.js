'use client';

import { useEffect, useRef, useState } from 'react';
import PlanScreen from './PlanScreen.js';
import AnalyzingScreen from './AnalyzingScreen.js';
import ResultsScreen from './ResultsScreen.js';
import TrackingScreen from './TrackingScreen.js';
import FeedbackScreen from './FeedbackScreen.js';
import PrefsSheet from './PrefsSheet.js';
import DataInfoSheet from './DataInfoSheet.js';
import AuthScreen from './AuthScreen.js';
import { streamRecommend, postJson } from '../lib/client/api.js';
import { deviceId, loadProfile, saveProfile, resetProfile, loadLastPlaces, saveLastPlaces } from '../lib/client/storage.js';
import { DEMO_TRIP } from '../lib/client/presets.js';
import { DEFAULT_PROFILE, normalizeProfile } from '../lib/scoring.js';

export default function SafeExitApp() {
  const [user, setUser] = useState(undefined); // undefined = checking, null = logged out
  const [screen, setScreen] = useState('plan');
  const [origin, setOrigin] = useState(DEMO_TRIP.origin);
  const [dest, setDest] = useState(DEMO_TRIP.dest);
  const [departure, setDeparture] = useState(null); // datetime-local string or null (= now)
  const [profile, setProfile] = useState(normalizeProfile(DEFAULT_PROFILE));
  const [showPrefs, setShowPrefs] = useState(false);
  const [showInfo, setShowInfo] = useState(false);
  const [progress, setProgress] = useState({});
  const [result, setResult] = useState(null);
  const [selectedId, setSelectedId] = useState(null);
  const [trip, setTrip] = useState(null);
  const [learned, setLearned] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const abortRef = useRef(null);

  useEffect(() => {
    setProfile(loadProfile());
    const last = loadLastPlaces();
    if (last?.origin && last?.dest) {
      setOrigin(last.origin);
      setDest(last.dest);
    }
    loadSession();
  }, []);

  async function loadSession() {
    try {
      const res = await fetch('/api/auth/me', { cache: 'no-store' });
      if (!res.ok) return setUser(null);
      const data = await res.json();
      setUser(data.user);
      // The account's saved preferences win over whatever this device had.
      if (data.profile) {
        const p = normalizeProfile(data.profile);
        setProfile(p);
        saveProfile(p);
      }
    } catch {
      setUser(null);
    }
  }

  async function logout() {
    await fetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
    resetProfile();
    setShowPrefs(false);
    setResult(null);
    setTrip(null);
    setScreen('plan');
    setUser(null);
  }

  // Any 401 from the server means the session expired: show the login screen.
  function handleAuthError(err) {
    if (/log in/i.test(err?.message || '')) {
      setUser(null);
      return true;
    }
    return false;
  }

  async function plan(fromOverride) {
    const from = fromOverride || origin;
    if (!from || !dest) return;
    if (fromOverride) setOrigin(fromOverride);
    setError('');
    setResult(null);
    setProgress({ stage: 'routes', message: 'Starting…', agents: {}, candidates: [] });
    setScreen('analyzing');
    saveLastPlaces({ origin: from, dest });
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const final = await streamRecommend(
        {
          origin: from,
          dest,
          // datetime-local is the phone's local time; convert to an absolute instant here.
          departure: departure ? new Date(departure).toISOString() : null,
          deviceId: deviceId(),
          profile,
        },
        (ev) => {
          setProgress((p) => {
            if (ev.type === 'stage') return { ...p, stage: ev.stage, message: ev.message };
            if (ev.type === 'routes') return { ...p, candidates: ev.candidates };
            if (ev.type === 'agent-start') return { ...p, agents: { ...p.agents, [ev.id]: { done: false } } };
            if (ev.type === 'agent-done')
              return {
                ...p,
                agents: {
                  ...p.agents,
                  [ev.agent.id]: { done: true, status: ev.agent.status, summary: ev.agent.summary, ms: ev.agent.ms, dataUsed: ev.agent.dataUsed },
                },
              };
            if (ev.type === 'conditions') return { ...p, conditions: ev.conditions, policy: ev.policy };
            return p;
          });
        },
        controller.signal,
      );
      setResult(final);
      setSelectedId(final.decision.recommendedId);
      setScreen('results');
    } catch (err) {
      if (err.name === 'AbortError') return;
      if (handleAuthError(err)) return;
      setError(err.message || 'Something went wrong.');
      setScreen('plan');
    }
  }

  function startTrip(routeId) {
    const route = result.candidates.find((c) => c.id === routeId);
    setTrip({ route, startedAt: Date.now() });
    setScreen('tracking');
  }

  async function submitFeedback(feedback) {
    setBusy(true);
    setError('');
    const rank = result.ranking.find((r) => r.id === trip.route.id);
    const recId = result.decision.recommendedId;
    const recRoute = result.candidates.find((c) => c.id === recId);
    const recRank = result.ranking.find((r) => r.id === recId);
    const summarize = (c, r) => (c && r ? { mode: c.mode, cost: c.cost?.high || 0, minutes: Math.round(c.durationMin), safety: r.safetyScore } : null);
    try {
      const res = await postJson('/api/feedback', {
        deviceId: deviceId(),
        profile,
        feedback,
        trip: {
          mode: trip.route.mode,
          routeId: trip.route.id,
          factors: rank?.factors || {},
          timeBand: result.departure.band,
          decidedBy: result.decidedBy,
          compare: { taken: summarize(trip.route, rank), recommended: summarize(recRoute, recRank) },
        },
      });
      setProfile(res.profile);
      saveProfile(res.profile);
      setLearned(res);
    } catch (err) {
      if (handleAuthError(err)) return;
      setError(`${err.message}. Your feedback was not saved.`);
    } finally {
      setBusy(false);
    }
  }

  function backToPlan() {
    setTrip(null);
    setLearned(null);
    setResult(null);
    setScreen('plan');
  }

  if (user === undefined) {
    return (
      <main className="app">
        <div className="screen center-screen">
          <div className="brand">SafeExit</div>
          <div className="hint">Loading…</div>
        </div>
      </main>
    );
  }
  if (user === null) {
    return (
      <main className="app">
        <AuthScreen onAuthed={() => loadSession()} />
      </main>
    );
  }

  return (
    <main className="app">
      {screen === 'plan' && (
        <PlanScreen
          origin={origin}
          dest={dest}
          setOrigin={setOrigin}
          setDest={setDest}
          departure={departure}
          setDeparture={setDeparture}
          profile={profile}
          error={error}
          onPlan={() => plan()}
          onPrefs={() => setShowPrefs(true)}
          onInfo={() => setShowInfo(true)}
          user={user}
        />
      )}
      {screen === 'analyzing' && (
        <AnalyzingScreen
          progress={progress}
          onCancel={() => {
            abortRef.current?.abort();
            setScreen('plan');
          }}
        />
      )}
      {screen === 'results' && result && (
        <ResultsScreen
          result={result}
          origin={origin}
          dest={dest}
          selectedId={selectedId}
          setSelectedId={setSelectedId}
          onStart={startTrip}
          onBack={() => setScreen('plan')}
        />
      )}
      {screen === 'tracking' && trip && (
        <TrackingScreen
          route={trip.route}
          origin={origin}
          dest={dest}
          onArrive={() => setScreen('feedback')}
          onEnd={() => setScreen('feedback')}
          onReplan={(here) => plan(here)}
        />
      )}
      {screen === 'feedback' && trip && (
        <FeedbackScreen
          route={trip.route}
          recommendedLabel={result?.candidates.find((c) => c.id === result.decision.recommendedId)?.label}
          busy={busy}
          error={error}
          learned={learned}
          onSubmit={submitFeedback}
          onSkip={backToPlan}
          onDone={backToPlan}
        />
      )}
      {showInfo && <DataInfoSheet onClose={() => setShowInfo(false)} />}
      {showPrefs && (
        <PrefsSheet
          profile={profile}
          user={user}
          onLogout={logout}
          onClose={() => setShowPrefs(false)}
          onReset={() => {
            const r = resetProfile();
            setProfile(r);
            postJson('/api/profile', { profile: r }).catch(() => {});
            return r;
          }}
          onSave={(p) => {
            const n = normalizeProfile(p);
            setProfile(n);
            saveProfile(n);
            postJson('/api/profile', { profile: n }).catch(() => {});
            setShowPrefs(false);
          }}
        />
      )}
    </main>
  );
}
