# @araxia/site

Static pages and five small functions for Vercel's free plan, plus a dev server that runs the same functions for tests and self-hosting.

| Path | What it is |
|---|---|
| `/` | The try-it page: approve with your own fingerprint, then try to cheat the till |
| `/verify` | Checks a receipt in the browser, line by line |
| `/spec` | The format on two pages, and every test vector |
| `/band` | The Fitbit Air recordings and the detector, with the numbers from other wearers |
| `/approve`, `/pair` | The phone side. This is `packages/gate/approve.html` byte for byte, served with its own hash-based policy |
| `/api/till/*` | The till: `start`, `pin`, `order`, `pay` |
| `/api/box/<id>/<n>` | The mailbox: `PUT` stores a message once, `GET ?wait=25` waits for one where the server may hold it open, and answers at once where it may not |

## Run it

```
npm run build -w @araxia/site      # bundles the functions into functions/ and the page scripts into public/
npm run dev -w @araxia/site        # http://127.0.0.1:42030, state in memory
npm test -w @araxia/site           # builds, then runs the tests
```

Passkeys need a secure origin, and a passkey's site name cannot be an IP address. Open `http://localhost:42030`, not `127.0.0.1`.

Environment variables, all optional:

- `DATABASE_URL`: a Postgres connection string (Neon works). Without it the state lives in the process, which suits tests and one self-hosted server and does not work on Vercel, where each request can land on a different instance.
- `ARAXIA_ORIGINS`: comma separated origins the till will pin, for when a proxy changes the host. Default: the origin of the request itself.
- `ARAXIA_APPROVAL_SECONDS`: how long a demo approval stays valid. Default 60.
- `ARAXIA_TILL_ID`: the name the till gives itself in every order.
- `ARAXIA_HOLD_SECONDS`: how long the mailbox may hold a question open while nothing has come. Default 25, and 0 on Vercel, where a held request is charged by the second. The page and the gate notice which of the two they are talking to and space their questions.
- `ARAXIA_SITE_URL`: read when the site is built, for the link picture. Default `https://tryaraxia.vercel.app`.

## How it fits together

- `server/store.ts` is the whole state interface: `get`, `set`, `claim` (write if absent, one winner among simultaneous callers), `incr`. `MemoryStore` and `postgresStore` (`server/pgstore.ts`, one table, works with `pg` and with PGlite) both pass the same contract tests.
- `server/till.ts` is the shop. It knows only the key it pinned from the visit's own registration, the orders it built itself, and the clock. It runs `verify()` from `packages/core` against the order it made, then claims the single-use number, then acts. Records are written once and never changed.
- `server/mailbox.ts` stores sealed messages and cannot read them.
- Rate limits use no login: one counter per hashed client address and one for everybody, in fixed windows, stored with the same store. Only the hash of an address is kept, and it expires with its window.
- Everything stored expires after an hour.
- The pages need no framework. Each has one small script. The policy forbids inline script and style, so every page is plain HTML with linked files.

## Checks

`npm run check` at the repository root runs types, lint and all tests, including PGlite for the Postgres store. The browser tests are Python Playwright with Chrome's virtual authenticator as the fingerprint, and run on their own:

```
python3 site/test/e2e/journey.py <shots dir> [width height light|dark]   # approve, five cheats, pay (needs the dev server running)
python3 site/test/e2e/pages.py <shots dir> chromium|firefox|webkit /band /verify /spec
python3 site/test/e2e/gate_phone.py                                      # the gate's phone test against this site's mailbox
python3 site/test/e2e/record.py site/static/recorded.json                # re-records the run shown to browsers without passkeys
```
