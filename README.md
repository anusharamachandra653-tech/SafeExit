# SafeExit v2: multi-agent safe-route recommendations for NYC

Users create an account (email + password), then enter any start and destination in New York City. All modes are compared every time: subway, Roosevelt Island Tram, ferry, bus, walking, Citi Bike and rideshare (Uber/Lyft), plus mixed routes such as tram → subway or bus → subway (each with its walking parts). Modes that can't serve a trip are listed with the reason.

**Live data:** subway & ferry itineraries from [Transitous](https://transitous.org) (official MTA / NYC Ferry timetables + live updates; free for non-commercial use, attribution required), live Citi Bike dock availability (GBFS), OpenStreetMap routing, Open-Meteo + NWS weather, NYPD and 311 open data.

**Recommendation rule:** within budget → time-of-day rule → rated Safe (≥75) → best score. If any option is rated Safe, a Safe option is always recommended, and if a safer option exists the explanation says why it wasn't chosen. Four specialist agents check live and public data, a Claude orchestrator picks the best option and explains the trade-offs, you get live tracking on an OpenStreetMap map, and feedback after the trip teaches the system your preferences.

Demo trip built in: **Cornell Tech → Trader Joe's, 405 E 59th St** (one tap on the home screen).

---

## 1. Deploy to Vercel (about 10 minutes)

1. **Put the code on GitHub.** Unzip, then:
   ```bash
   cd safeexit
   git init && git add . && git commit -m "SafeExit v2"
   ```
   Create an empty repo on GitHub and push to it.
2. **Import it in Vercel.** vercel.com → Add New → Project → pick the repo. Vercel detects Next.js; keep the defaults.
3. **Add environment variables** (Project → Settings → Environment Variables). Use `.env.example` as the reference:
   | Variable | Required? | Value |
   |---|---|---|
   | `AUTH_SECRET` | **Yes** | Any long random string; signs login sessions. Generate: `openssl rand -hex 32` |
   | `ANTHROPIC_API_KEY` | Yes, for AI | From console.anthropic.com (set a monthly spend limit there) |
   | `CONTACT_USER_AGENT` | Yes | e.g. `SafeExit student prototype (netid@cornell.edu)`. OpenStreetMap and the National Weather Service require a contact. |
   | `NYC_OPEN_DATA_APP_TOKEN` | Recommended | Free: data.cityofnewyork.us → sign in → Developer settings → Create app token |
   | `ORCHESTRATOR_MODEL` / `AGENT_MODEL` | Optional | Defaults `claude-sonnet-5-5` / `claude-haiku-5-5` |
4. **Add storage (required for accounts):** Project → Storage → Marketplace → **Upstash for Redis** → connect it to the project. It sets `KV_REST_API_URL` and `KV_REST_API_TOKEN` automatically. User accounts, preferences and feedback live there. Without it, sign-up shows an error telling you to add it.
5. **Deploy**, or redeploy after adding variables, since variables apply only to new deployments.
6. **Check it:** open `https://<your-app>.vercel.app/api/health?ping=1`. Every source should say `"ok": true`, including Claude.

**On your phone:** open the URL in Safari → Share → *Add to Home Screen*. It launches full-screen like an app. Location access works because Vercel serves HTTPS.

### Run locally first (optional)
```bash
npm install
cp .env.example .env.local   # fill in the key
npm run dev                  # http://localhost:3000
npm test                     # 12 logic + end-to-end tests (no network needed)
```

---

## 2. How it works

```
Phone (Next.js PWA) ──POST /api/recommend──►  Orchestrator (Vercel function, streams progress)
                                               │
                     1. Route builder ─────────┤  OSRM walk / bike / car routes (OpenStreetMap)
                                               │  Subway + tram stations from OpenStreetMap → estimated transit options
                     2. Specialist agents (in parallel)
                        ├─ Weather Agent   Open-Meteo forecast for departure hour + NWS active alerts
                        ├─ Crime Agent     NYPD complaints (NYC Open Data) within 120 m of each exposed segment
                        ├─ Lighting Agent  sun position + OpenStreetMap `lit` tags + 311 street-light outage reports
                        └─ Crowd Agent     open businesses near the path (OSM, by time of day) + station ridership curve
                        Each returns a 0–100 risk per route + findings; a small Claude model writes its summary.
                     3. Baseline ranking   your weights × agent risks, balanced against time & cost, budget = hard limit
                     4. Claude Orchestrator  reads all reports, your preferences and recent trip feedback,
                                             picks the option, explains why + trade-offs (validated; falls back to rules)
Phone ──every 2 min──► /api/track   re-checks weather, alerts, darkness, nearby incidents & light outages at your position
Phone ──after trip──► /api/feedback updates your factor weights and safety/speed balance; stored in Redis
```

**Agentic design choices worth explaining to judges**
- The specialists compute their risk scores **in code from real data** and use the LLM only to explain. The model can't make up a crime statistic.
- The orchestrator **must choose from the scored options**. Its output is validated: an unknown id, or an over-budget pick, is rejected and the rule-based decision is used, with the UI saying so.
- **Learning** means preference learning, not model training. Every trip moves the rider's weights (e.g. "lighting matters more to me") and the safety/speed balance. The orchestrator also reads the last 5 trip notes and community averages, so it can say things like "you rated the tram 4/5 last time".
- Every agent report shows its **status** (Live / Estimated / Partial / Unavailable), sources, and how long it took.

## Accounts
- Sign up / log in with email + password (hashed with scrypt; never stored in plain text).
- Sessions are signed, HTTP-only cookies valid for 30 days.
- Every API that costs money (Claude, data lookups) requires a logged-in user.
- Preferences and learning are saved per account, so they follow the user across devices.

## 3. Time-of-day policy (lib/policy.js)
| Window | Rule | Exceptions |
|---|---|---|
| 6 AM–4 PM | Public options first (tram, subway, ferry, walk, bike); agents pick which | Severe weather alert / very bad weather, or no public option → all options compete |
| 4–10 PM | The condition-aware score decides | — |
| 10 PM–6 AM | Door-to-door rideshare first | Rideshare over budget or switched off → safest public option |

The active rule is shown at the top of every result and in "Why this ranking?". Claude must pick within it; anything else is rejected. Change the hours in `POLICY_HOURS`.

## 4. Honest limitations (say these in the demo)
| Area | Reality |
|---|---|
| Crime | NYPD data is **historical** and published quarterly. It shows reported incidents near a path at a similar hour, not live danger. Reporting differs by neighborhood. |
| Crowd | **Estimated.** There's no free live crowd feed; it uses open businesses + a typical subway ridership curve. |
| Transit | Stations and walking legs are real; **ride and wait times are modeled**, not the live MTA schedule. Line matching uses OpenStreetMap tags. |
| Rideshare | Drive time is OSRM free-flow (no live traffic); fare is a modeled range. **No booking.** Lyft integration is future work. |
| Tracking | Browser GPS works **while the page is open** (the app keeps the screen awake). Background tracking needs a native app. |
| Coverage | NYC only (the data sources are NYC datasets). |
| Free services | OSRM, Nominatim and Overpass are free community servers with rate limits: fine for a demo, not for production traffic. |

## 5. Demo video script (about 3 minutes)
1. **Home:** tap the *Demo trip* card (Cornell Tech → Trader Joe's). Mention you can type any NYC address or use GPS.
2. Show the policy: plan with **Leave at… 10:00 AM** (→ tram, green "Daytime" banner), then **Leave at… 11:30 PM** (→ rideshare, blue "Late night" banner). Open "Why this ranking?" each time.
3. **Find my safest option:** narrate the Analyzing screen. Each agent turns green with its timing and status, then the orchestrator runs.
4. **Results:** read the headline and why. Point at the risk bars per option. Tap a different option to see its legs on the map (dashed = estimated). Open the **Crime Agent** report to show the sources and the caveat.
5. **Preferences:** set a budget of $5. The rideshare is now marked over budget and drops. Then reset the budget.
6. **Start trip:** show Live GPS (walk a few steps outside if you're filming there), or switch to **Simulate 20×** for a laptop video. Show the check-in advisories, *Share ETA* and the 911 button.
7. **Arrive → feedback:** rate 2/5, pick *Lighting*, choose *Should have been safer*. Show **What SafeExit learned** (weights moved).
8. **Plan the same trip again:** the balance has shifted, and the orchestrator's reasoning can now cite your feedback.

## 6. Project layout
```
app/api/recommend   streaming orchestrator endpoint
app/api/track       live-trip check-ins
app/api/feedback    learning + storage
app/api/geocode     NYC address search (Nominatim)
app/api/health      config + source checks (?ping=1)
lib/agents/         weather, crime, lighting, crowd (+ shared helpers)
lib/orchestrator.js Claude orchestration + rule fallback
lib/routing.js      OSRM + transit estimation
lib/scoring.js      transparent ranking
lib/learning.js     feedback → preference updates
components/         phone UI screens + Leaflet map
tests/              node --test (logic + mocked end-to-end)
```

Data © OpenStreetMap contributors (ODbL); NYC Open Data; Open-Meteo (CC BY 4.0); National Weather Service.
