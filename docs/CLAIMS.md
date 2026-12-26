# Claims

Each claim names the test that shows it. The right column says what we do not claim. Tests run with `npm run check` (types, lint, vitest for core, form, gate and site) and `pytest` (the band bridge) unless the test column says otherwise. Browser scripts need Python Playwright and are run by hand: `npm run test:browser -w @araxia/gate`, `python3 site/test/e2e/journey.py`, `python3 site/test/e2e/gate_phone.py`, `python3 scripts/walkthrough.py`, `python3 packages/gate/test/browser/claude_session.py`. They use Chrome's virtual authenticator in place of a fingerprint. With `ARAXIA_SITE=https://tryaraxia.vercel.app` the two site scripts run against the deployed site and its Postgres database, and both passed there on 25 December 2026.

No test here used a real phone, real Touch ID or Face ID, Safari or Firefox passkeys, or a Fitbit band. Every claim below is limited to what was run.

## The format and the checks

| We claim | Test | We do not claim |
|---|---|---|
| A receipt is the action plus the passkey's own WebAuthn response. No server signs it. | `packages/core/test/receipt.test.ts` (a receipt passes every check with ES256 and EdDSA) | That the person understood what they signed. |
| The verifier rebuilds the challenge from the action it expects, not from the receipt. A receipt whose signature belongs to another action is refused. | `receipt.test.ts` ("refused when the expected action is another one with the same signature"), vectors `changed-action`, `response-for-another-action` | Anything about an action the verifier did not build itself. `araxia verify` and `/verify` with no expected action check the receipt alone. |
| Changing any single byte of a receipt makes it fail. | `receipt.test.ts` ("breaks a receipt at every single byte of its JSON", and at every character of the base64url text) | |
| Each of 38 bad vectors fails exactly the check it names, and 5 good vectors pass. The checks run in a fixed order and each fails with its own sentence. | `packages/core/test/vectors.test.ts` | That another implementation agrees. We have one implementation. |
| One canonical form: RFC 8785 JSON, a strict parser (no duplicate keys, no trailing data), one spelling of base64url. | `canonical.test.ts`, vectors `duplicated-keys`, `non-canonical-json-*`, `padded-base64` | Binary request bodies. Bodies must be text. |
| Signatures are checked under the algorithm the key was pinned with (ES256, RS256, EdDSA). DER signatures are accepted in one encoding only. | `der.test.ts`, `enroll.test.ts`, vector `algorithm-confusion` | Attestation. Registration uses "none", so enrollment alone does not prove the device holds the key. The first signed approval does. |
| An action that cannot be shown plainly is flagged: unknown kind or field, control and direction-changing characters, invisible characters, mixed alphabets in one word, non-ASCII or credential-carrying addresses. | `packages/core/test/action.test.ts` ("what cannot be shown plainly"), vectors `direction-override-in-payee`, `lookalike-letters-in-payee`, `control-character-in-memo`, `unknown-kind`, `unknown-field` | That every confusable string is caught. Look-alikes inside the plain Latin alphabet (a capital I and a lowercase l) pass. Letters from the phonetic alphabets and the dotless i are flagged. |

## The approval page

| We claim | Test | We do not claim |
|---|---|---|
| For a command that runs a script, the script text and the changed files come straight after the headline, in larger type. The times asked and valid until are in the fine print, with a countdown above. A question about araxia itself shows one sentence and keeps its fields in the fine print. | `packages/gate/test/browser/local.py`, screenshots by hand | That a person reads them. |
| The page computes the challenge from the action it shows. It disables the approve button for a direction override, a zero-width space, mixed alphabets, an unknown kind, an extra field and an expired request, and writes hidden characters as `[U+202E]`. | `packages/gate/test/browser/page_safety.py` (12 checks, by hand) | That a person reads what is shown. |
| The page is one file with a content security policy that allows only its own script and style. Its SHA-256 is published, printed when the gate opens it, and the site serves the same bytes for `/approve` and `/pair`. | `packages/gate/test/page.test.ts`, `site/test/build.test.ts` | That a phone checks the hash. The phone loads the page from the site, and nothing on the phone compares it to the published hash. |
| Pairing a phone and every later question reach the phone through the mailbox, and the phone can approve or refuse with a note. | `packages/gate/test/browser/phone.py` (9), `site/test/e2e/gate_phone.py` (5) against the site's mailbox, local and deployed | Web Push. The phone page has to be open. |
| The open phone page keeps going through a lost network and a reload, moves on when a question runs out, and stops asking after ten quiet minutes until someone touches it. | `phone.py short` (12) | How a real phone treats a page in the background. |

## The gate

| We claim | Test | We do not claim |
|---|---|---|
| The gate carries out an approval once. Twelve separate processes racing for one nonce give one winner, and a claim is never released. | `packages/gate/test/state.test.ts`, `carry.test.ts` ("runs the approved argument list once, and the second try is refused") | Idempotency at whatever the command talks to. A crash after the claim spends the approval. |
| The program is compared by size, modification time, change time and inode, and the relative files a node script loads are hashed with it. | `plan.test.ts`, `attacks2.carry.test.ts` | Files loaded by other means, and anything in `node_modules`. |
| The localhost page listens on 127.0.0.1 and ::1, and the gate will not start when either is taken. | `attacks2.carry.test.ts` | Which address a browser chooses for `localhost`. |
| It runs exactly the approved argument list, from the approved folder, without a shell. A different command or folder under the same receipt is refused. | `carry.test.ts` | |
| A commit, a newly dirty file, an edit to an already dirty file, a swapped script, a replaced program or a moved folder between approval and run stops the run and spends the approval. | `packages/gate/test/plan.test.ts`, `carry.test.ts`, `hook.py` ("a change after approval blocks the run") | A change in the microseconds between the last comparison and `exec`. |
| It refuses a receipt from a key it never pinned, one that has expired, and one made for another machine. | `carry.test.ts` | |
| `araxia resume` needs a terminal and an approval from a pinned key, so a program that opens a pseudo-terminal cannot lift the pause by itself. | `local.py`, `attacks2.cli.test.ts` | |
| It shows an answer for exactly the action it built. A signature over a different amount is refused and the failing check is named. | `packages/gate/test/ask.test.ts` | |
| Two refusals in a row pause asking for five minutes. One question is open at a time across all processes. | `ask.test.ts`, `state.test.ts` ("one question at a time"), `local.py` | That this stops a tired person approving a flood. We did not measure that. |
| The localhost page server listens on 127.0.0.1, rejects a wrong `Host` header (DNS rebinding), needs a token that travels in the URL fragment, rejects cross-site fetches and wrong origins, and takes one answer. | `packages/gate/test/local.test.ts` | |
| The mailbox sees random ids, sizes and times. Messages are sealed with the direction, number and mailbox id as authenticated data, so a mailbox cannot swap, replay or edit one, and an oversized answer is rejected. | `packages/core/test/mailbox.test.ts`, `packages/gate/test/mailbox.test.ts` ("a hostile mailbox") | That a mailbox cannot lose or delay messages. It can. |
| `araxia request` adds secrets at the last moment, shows them by name only, removes them from the answer (also in capital hex, percent-encoding with lower case digits and Go's JSON escapes, and before the answer is cut to 1 MiB), does not follow redirects, and does not put a secret value in an error message. | `packages/gate/test/request.test.ts`, `attacks2.request.test.ts` | That an agent with another path to the same secrets is stopped. |
| The state folder is private to the user. Config updates from many processes lose nothing. | `state.test.ts` | |
| `araxia export` prints a receipt with the pinned key it was signed by, and refuses a receipt from an unpinned key. | `packages/gate/test/cli.test.ts` | |

## The hook

| We claim | Test | We do not claim |
|---|---|---|
| The hook guards by the parsed command: shells, pipes, subshells, `sudo`, `env` (also `-S`), `sh -c`, `eval`, `xargs`, `npx -c`, script files (also by their own path), `make` recipes, code given to an interpreter on the command line, in a here-document or through a pipe from `echo`, `printf` or `cat`, `package.json` scripts (after `cd`, `--prefix`, workspace flags and npm options that take a value), git aliases and a rule's command inside any quoted argument of an unknown program are looked through. Rules also match the start of a long option or npm command name, `vc` for `vercel`, `--target production` and `docker buildx build --push`. Globs, brace lists and `$'...'` count as unreadable, and anything unreadable counts as guarded. Reading is bounded to 400 command texts and three seconds. About 70 phrasings must wait and 24 must pass, and `attacks.guard.test.ts` and `attacks2.guard.test.ts` hold 79 more attacks. | `packages/gate/test/guard.test.ts`, `attacks.guard.test.ts`, `attacks2.guard.test.ts` | That every way of running a command is seen. An alias or function that shadows a program that exists on `PATH`, an interpreter that builds a command string at run time, a file that a Python or other script loads, and a tool that is not named in the hook's matcher, are not. |
| A guarded command is rewritten to `araxia run --ticket N` after approval. It runs once, a second try is refused, a refusal denies with the person's note, and a chain is shown whole. | `packages/gate/test/browser/hook.py` (14, by hand), `scripts/walkthrough.py` | |
| It holds in real Claude Code sessions with permission prompts switched off. `git push --force` waited for the person when the agent ran it, when a sub-agent ran it, in the background and through the Monitor tool. After a yes the push ran once, after a no the remote had not moved and the agent was told the person's reason. | `packages/gate/test/browser/claude_session.py` (10, by hand, Claude Code 2.1.358 on macOS) | Other versions, other agents, or a tool the hook is not attached to. |
| The hook is also called for `Monitor`, and any tool it is called for that carries a `command` is guarded like Bash. The entry names a link to node on `PATH` instead of the versioned file, and `araxia repair` and `araxia status` fix and report a hook that points at a missing file. | `packages/gate/test/claude.test.ts`, `attacks2.hook.test.ts` | That an upgrade of node was tried. |
| File tools, including Grep and Glob, are denied access to the state folder, including through a symlink and including a search that starts above it. Writing `~/.claude/settings*.json` is denied. | `cli.test.ts`, `hook.py`, `attacks.hook.test.ts` | That an agent with a shell outside the hook cannot edit the folder. See THREATS.md. |
| The hook blocks when it cannot read its input or has no config, and the entry `araxia setup` adds says `onFailure: "block"` with a 900 second timeout. | `cli.test.ts`, `claude.test.ts` | A hook that hangs. With the program missing, Claude Code 2.1.358 blocked the command (`claude_session.py`). We did not wait out the 900 seconds. |
| `araxia setup` keeps a copy of the program in the state folder, also when started through the link that `npx` makes. | `packages/gate/test/claude.test.ts`, `scripts/walkthrough.py` | |

## The till on the site

| We claim | Test | We do not claim |
|---|---|---|
| The till knows only the key pinned from the visit's own registration, the orders it built, and the clock. It rebuilds the order, verifies, then claims the single-use number. | `site/test/till.test.ts` | That the till is a real shop. It moves no money. |
| A changed amount, a different payee, an approval used for another order, an expired approval and a signature from a key the visit did not pin are each refused. A refused changed amount burns nothing. | `till.test.ts`, `site/test/e2e/journey.py` | |
| Ten simultaneous payments of one approval pay once, on memory and on Postgres through PGlite, and through the `pg` driver over sockets with eight connections. | `till.test.ts`, `site/test/store.test.ts`, `site/test/pgdriver.test.ts` | Ten at once on the deployed database. There we ran the trial one step at a time. |
| The site answers with a plain sentence when its database is down, tries again on the next request, and survives the database closing its connections. | `site/test/env.test.ts` | |
| Rate limits need no login: one counter per hashed address and one shared ceiling. Everything stored expires after an hour. | `site/test/limits.test.ts`, `store.test.ts` | |
| The page works without passkey support (recorded run, labelled as recorded), without JavaScript, with reduced motion, by keyboard, and at 200 and 400 percent zoom. | `site/test/e2e/extras.py` (by hand; the no-passkey case ran in Chromium, Firefox and WebKit) | Passkeys in Safari or Firefox. |

## The band

| We claim | Test | We do not claim |
|---|---|---|
| A Fitbit Air that is taken off keeps repeating its last heart rate. In our capture the same number came for 168 seconds. | `capture/hr_offwrist.jsonl`, `docs/band.md` (table printed by `python -m analysis.measure`, checked by `tests/test_band_doc.py`) | That other Air units or firmware do the same. We have one band. |
| The bridge reports READY when the value changed within 15 seconds (`tests/test_presence.py`). On 66 other wearers (Fitbit Charge 6, public data) 15 seconds refuses 1.87% of worn time; 8 seconds refused 6.89%. | `docs/band.md`, `tests/test_band_doc.py`, `tests/test_presence.py` | That this holds for the Air, for movement, or for other people. |
| The gate only asks the bridge, over a socket in a folder that must be owned by the user and mode 0700. A missing bridge, an odd answer, a late answer, a recording, or any state but READY refuses. Presence can refuse and can never approve. | `packages/gate/test/presence.test.ts` (against the real Python bridge playing a recording), `packages/gate/test/carry.test.ts`, `tests/test_server.py` | That presence shows who wears the band. |
| A replayed recording, a made-up pulse, someone else wearing the band, a quick hand-over all read READY. | `tests/test_limits.py` | That any of them is detected. They are not. |
| Heart data stays on the machine. The bridge's answer holds a state and two durations. | `tests/test_server.py`, `tests/test_limits.py` | |
| The Bluetooth reader (`bridge/band.py`) works with a band. | No test. | We did not run it against a band. |

## What we do not claim anywhere

- That a person understood what they approved, or that approving was wise. Studies of people approving agent actions find refusals in a few percent of requests, and we measured nothing about people.
- That a model, a classifier or a heart rate protects anyone. No model is in the trust boundary and the gate contains none.
- That an agent running as you, with a shell outside the hook, is stopped. See THREATS.md.
- That any of this was tested on a phone, a band, Safari or Firefox.
