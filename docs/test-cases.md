# Test Cases

Automated checks live in `backend/` and run with `npm test`.

| File | What it checks |
| --- | --- |
| `services/dispatch.test.js` | Skill, distance, rating, load, service duration, travel gap, midnight spill |
| `services/replay.test.js` | Overlapping orders: old rule stacks them, weighted rule splits them |
| `services/rating.test.js` | Invalid ratings are ignored; one five-star review does not replace the prior |
| `services/auth.test.js` | Eight failures within 15 minutes lock the key; older failures do not count |
| `services/http.test.js` | Anonymous order, replay and worker list return 401; the ninth bad password returns 429; an enterprise session can read replay |

The auth and HTTP checks use the MySQL database named in `backend/.env`. They delete the failure rows and session they create.
