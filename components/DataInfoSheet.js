'use client';

// Static explainer: where each agent's data comes from, how fresh it is, and what it can't tell you.

const AGENTS = [
  {
    name: 'Route builder (all 6 modes)',
    sources: [
      ['Transitous: official MTA subway & NYC Ferry timetables, live updates where published', 'https://transitous.org/sources/', 'Live'],
      ['Citi Bike live station feed (bikes & docks right now)', 'https://gbfs.citibikenyc.com/gbfs/en/station_status.json', 'Updated every minute'],
      ['OpenStreetMap routing (walking, cycling, driving)', 'https://www.openstreetmap.org/copyright', 'Community-maintained'],
    ],
    fetches: 'Real subway, bus and ferry itineraries with departure times, including mixed routes (e.g. tram → subway, or subway then a walk), the nearest Citi Bike dock that has bikes right now, and street routes for walking and driving.',
    scores: 'Every mode is either offered or shown as not available with the reason (e.g. no ferry landing near the destination).',
    limits: 'The Roosevelt Island Tram timetable is not published as open data, so its times are estimated. Rideshare prices are estimates (no live quote).',
  },
  {
    name: 'Weather Agent',
    sources: [
      ['Open-Meteo forecast', 'https://open-meteo.com', 'Hourly forecast, updated several times a day'],
      ['National Weather Service alerts', 'https://www.weather.gov', 'Official active alerts, real time'],
    ],
    fetches: 'Temperature, feels-like, rain/snow, wind gusts and visibility for your departure hour at the trip midpoint, plus any active alerts.',
    scores: 'Outdoor severity (0–100) × minutes each option spends walking, biking or waiting outside.',
    limits: 'Forecasts reach ~2 days ahead. Microclimates (wind on bridges) are not modeled.',
  },
  {
    name: 'Crime Agent',
    sources: [['NYPD Complaint Data, Current Year To Date', 'https://data.cityofnewyork.us/d/5uac-w243', 'Published quarterly']],
    fetches: 'Up to 20,000 complaints from the last 365 days inside a box around your routes: date, time, offense type, premises type and location only.',
    scores: 'Complaints within 120 m of each walking/waiting stretch, weighted by offense type (robbery/assault count most), how close the incident hour is to your departure, and minutes spent there. Time inside a car or train is not counted.',
    limits: 'Historical reports, not live danger. Reporting differs by neighborhood. Suspect/victim demographics are never downloaded.',
  },
  {
    name: 'Lighting Agent',
    sources: [
      ['Sun position (computed)', 'https://gml.noaa.gov/grad/solcalc/', 'Exact for any time'],
      ['OpenStreetMap street lighting tags', 'https://www.openstreetmap.org/copyright', 'Community-maintained'],
      ['NYC 311 street-light reports', 'https://data.cityofnewyork.us/d/erm2-nwe9', 'Updated daily'],
    ],
    fetches: 'Whether it is daylight, twilight or dark; which streets along your path are tagged lit/unlit; street-light outage reports from the last 45 days.',
    scores: 'Unlit share + nearby outages per stretch, multiplied by darkness. In daylight this is ~0.',
    limits: 'Many streets have no lighting tag (assumed 75% lit). 311 reports show complaints, not every broken light.',
  },
  {
    name: 'Crowd Agent',
    sources: [
      ['OpenStreetMap businesses', 'https://www.openstreetmap.org/copyright', 'Community-maintained'],
      ['Typical subway hourly activity curve', 'https://data.ny.gov', 'Built-in estimate'],
    ],
    fetches: 'Bars, restaurants, delis, 24/7 stores, pharmacies and similar places within 80 m of your path.',
    scores: 'Fewer places likely open at that hour = more isolated. Station waits use typical ridership for the hour.',
    limits: 'An estimate: no free live crowd data exists. Opening hours are approximated by business type.',
  },
  {
    name: 'Orchestrator Agent (Claude)',
    sources: [['Anthropic Claude API', 'https://docs.claude.com', 'Runs on each request']],
    fetches: 'Nothing on its own. It reads the four reports, the baseline score, current conditions, your preferences and your last 5 trip notes.',
    scores: 'Chooses among the options allowed for the time of day and within budget, close to the top score, and explains the choice in plain language. Its answer is checked before it is shown.',
    limits: 'It is told to use only the facts it was given and to flag missing or estimated data.',
  },
];

export default function DataInfoSheet({ onClose }) {
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" onClick={(e) => e.stopPropagation()}>
        <div className="grabber" />
        <h2>How the agents get their data</h2>
        <p className="hint">
          Every recommendation is built from public data fetched at the moment you ask. Nothing is pre-trained or invented. Each agent card in your results shows exactly what it pulled for that trip.
        </p>
        {AGENTS.map((a) => (
          <div key={a.name} className="card subtle info-block">
            <strong>{a.name}</strong>
            <div className="sources">
              {a.sources.map(([n, url, fresh]) => (
                <a key={n} href={url} target="_blank" rel="noreferrer">
                  {n} <span className="hint">· {fresh}</span>
                </a>
              ))}
            </div>
            <dl className="data-table">
              <dt>Fetches</dt>
              <dd>{a.fetches}</dd>
              <dt>Scoring</dt>
              <dd>{a.scores}</dd>
              <dt>Limits</dt>
              <dd>{a.limits}</dd>
            </dl>
          </div>
        ))}
        <div className="card subtle info-block">
          <strong>Time-of-day policy</strong>
          <p className="hint">
            6 AM–4 PM: public options first (tram, subway, ferry, walk, bike). The agents choose the best one; rideshare only competes in severe weather or when no public option exists.
            4–10 PM: the data decides. 10 PM–6 AM: door-to-door rideshare first, unless it is over your budget or switched off. The active rule is shown at the top of every result.
          </p>
        </div>
        <div className="card subtle info-block">
          <strong>How conditions change the weighting</strong>
          <p className="hint">
            On a clear day every option is usually safe enough, so cost and speed decide (walk, tram or subway). When it is dark, late or bad weather, safety counts much more, and a door-to-door ride can become the best choice. Options that are &quot;safe enough&quot; (risk under 15) are treated as equally safe.
          </p>
        </div>
        <div className="bottom-bar static">
          <button className="primary" onClick={onClose}>Got it</button>
        </div>
      </div>
    </div>
  );
}
