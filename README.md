# Araxia

Your agent asks. Your fingerprint answers, for exactly that and nothing else.

A coding agent wants to run `vercel deploy --prod`, publish a package, force-push or send a request with a secret in it. Araxia shows you the exact command on your laptop or your phone. Your passkey signs that action. A small program on your own machine, `araxia`, checks the signature against a key you pinned, runs exactly what you saw, once, and keeps a receipt that anyone can check later without asking us.

The hackathon version of this project is kept under the git tag `hackrice-2026`. Files removed since then stay in git history, including a device address and a serial number that were committed before the cleanup.

## One minute

You need Node 22 or newer, a browser with passkeys, and a terminal.

```
git clone https://github.com/kushwahaamar-dev/araxia && cd araxia
npm install
./scripts/pack.sh
npx -y file:$PWD/release/araxia.tgz setup
```

`setup` prints a link to a page on `localhost`. Open it if it did not open by itself, and touch the sensor to make a key, then once more to prove the key signs. It then offers to add a hook to Claude Code's `~/.claude/settings.json` and shows the lines first. It keeps a copy of the program in `~/.araxia/bin`, so from then on:

```
node ~/.araxia/bin/araxia.mjs run -- git push origin main
```

shows the command, the folder, the git commit and any changed files, waits for your touch, checks again that nothing changed, and runs it. With the hook installed, Claude Code's own `git push --force`, `npm publish`, `vercel deploy --prod` and a few others wait for you the same way. `araxia guard add "git push"` adds a rule. The hook also sees Claude Code's file tools, so it can keep the agent out of araxia's folder and out of the settings that load the hook.

To try the idea without installing anything on your machine, run the site and open `http://localhost:42030`:

```
npm run build -w @araxia/site
npm run dev -w @araxia/site
```

You play the agent. You approve a $42 payment with your own fingerprint, then try five ways to cheat a separate till that knows only your public key. Each fails on a named check.

A real phone needs the site on an https address (a passkey will not work for a plain http address that is not `localhost`). Nothing here is hosted yet. `araxia pair --site https://...` pairs a phone against a site you run.

## How it works

1. The gate builds an action: a JSON object with the command, the folder, the commit, the files that differ, which machine it is for, a fresh random number and a time limit. Everything in it is shown to you.
2. The approval page hashes the action it shows. That hash, with a fixed domain string, is the WebAuthn challenge. The page never takes a digest from anyone.
3. Your passkey signs. The receipt is the action plus the WebAuthn response. No server signs anything.
4. The gate checks the receipt against the action it built itself, never against the one that came back: the key is one it pinned, the site and origin are pinned, the type, the challenge, user presence and verification, the signature, the time. Then it claims the random number by creating a file that can only be created once, looks at the machine again, and runs the exact argument list without a shell.
5. For a phone, the question and the answer pass through a mailbox on the site. They are sealed with a key that only travelled in the QR code's URL fragment, so the mailbox sees random ids, sizes and times, and can lose or delay a message but not read, change or forge one.

Optionally, with `araxia presence required`, the gate also asks a small program that reads a Fitbit Air over Bluetooth whether the band looks worn. It can only refuse. `docs/band.md` explains the measurement behind it: a band that is taken off keeps repeating its last heart rate.

## What it does not do

An agent that can reach your credentials another way can walk around the gate. `araxia` runs as you. An agent with a shell outside the hook could edit `~/.araxia/config.json` and pin its own key. To close that, make the harness enforce the hook, deny the state folder in the sandbox, and keep secrets only in the gate. `docs/THREATS.md` has the details, including what we found when we tried the attacks in the research papers we read.

Approval is not understanding. People approve most requests they are shown, so the strongest part of the design is what the gate refuses whatever anyone approved: a changed command, a second use, a key it does not know.

The phone page is served by the site. A site operator could serve a page that shows one thing and signs another action. The gate would refuse a signature over any other action, but you would have been shown something false. On the laptop the page comes from the program itself.

We tested with Chrome's virtual authenticator standing in for the fingerprint. We did not test a real phone, real Touch ID, Safari or Firefox passkeys, a Fitbit band, a real Claude Code session or a deployed site. `docs/CLAIMS.md` lists each claim with the test that shows it and what we do not claim.

## Layout

- `packages/core`: action format, RFC 8785 canonical JSON, challenge, receipt, verification, mailbox encryption, test vectors. WebCrypto only, no dependencies.
- `packages/gate`: the `araxia` program and the approval page. Its README is the reference for commands.
- `packages/form`: the shared look of the pages.
- `site/`: the try-it page, `/verify`, `/spec`, `/band`, the mailbox and the till, for Vercel's free plan.
- `bridge/`, `capture/`, `analysis/`: the heart rate band presence work. Python.
- `docs/`: `CLAIMS.md`, `THREATS.md`, `band.md`.

## Checks

```
npm install
npm run check      # types, lint, vitest for every package and the site
pytest -q          # the band bridge (pip install bleak pytest ruff mypy; also ruff check . and mypy --strict bridge analysis tests)
```

The browser scripts (`npm run test:browser -w @araxia/gate`, `site/test/e2e/*.py`, `scripts/walkthrough.py`) need Python Playwright with Chrome and run by hand. Ports 42030 to 42039 are for local servers.

MIT license. Report security problems as described in `SECURITY.md`.
