# Architecture

Express serves the static pages and the API. Orders, workers, stations, sessions and dispatch decisions are stored in MySQL.

```
frontend/                 customer, station, worker, enterprise pages
   │  fetch, same-origin cookie
   ▼
backend/
   ├── server.js           CORS allowlist, security headers, static files
   ├── routes/             orders, stations, workers, session, config
   ├── services/dispatch.js  one pure scoring function
   ├── services/claim.js     transactional claim, complete, cancel, release
   └── schema.js           additive columns and session tables
```

`decideDispatch` filters by station status, worker status, skill, distance and overlapping bookings, then scores distance 0.5, rating 0.3 and load 0.2. Auto dispatch, station recommendation and the worker pending list call this function. A station manager may pick another eligible worker. Claim checks eligibility again inside a transaction.

Travel time is haversine kilometers at 30 km/h. A job that crosses midnight occupies the next morning when the date is `YYYY-MM-DD`. DeepSeek, when configured, only adds skill tags from the note. It does not choose the worker.

On complete, cancel, review or release, the latest decision row records the outcome. Replay compares the old nearest-plus-rating rule with the current weighted rule, and only includes orders that already have customer coordinates.
