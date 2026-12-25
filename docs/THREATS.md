# Threats

Who can do what, and what we found when we tried the attacks from the research we collected. "Test" names the test that shows the result. "Not tested" means we reasoned about it and ran nothing.

## What Araxia is built to stop

An agent asks to run a command or send a request. A person approves the exact action with a passkey. The machine that carries it out checks the signature against a key it pinned, runs exactly what was shown, once, and keeps a receipt. The server in the middle is a mailbox that holds sealed messages.

## Who can do what

| Who | Can | Cannot | Test |
|---|---|---|---|
| The agent, using the hook or `araxia run` | Ask. Say no is one tap, so it can be refused with a note. | Approve, change what was approved, run something else under an approval, use an approval twice, or reach the state folder through Claude Code's file tools. | `carry.test.ts`, `hook.py`, `cli.test.ts` |
| The agent, with a shell outside the hook | Edit `config.json` and pin its own key, read `secrets.json`, replace the program copy in `~/.araxia/bin`, call a program the rules do not name. | Nothing here stops it. Araxia runs as you. | Not tested. This is the main limit, see below. |
| The agent, with a shell inside the hook, naming the state folder or the Claude Code settings in a way the shell expands (a glob, a quote in the middle of the name, a brace, `$(echo .araxia)`, `$'...'`) | Nothing it can spell as a word of the command. The hook resolves quotes, matches globs and braces against the folder names, and guards the command. It does the same for `~/.claude/settings.json` and `.claude/settings.local.json`, which can switch the hook off. The Write, Edit, Read, Grep and Glob tools are denied the state folder, and the settings files may not be written. | Code the agent writes and runs (`python -c` that builds the path from pieces) can still reach the folder. The hook reads words, not what a program does. | `attacks.guard.test.ts`, `attacks.hook.test.ts` |
| The agent, running `araxia setup`, `pair`, `forget`, `resume` or `presence off`, with any environment it chooses | Nothing through the normal commands without a person at a terminal. Once a key exists, pair, forget and removing a rule or presence also need an approval from that key. The pair approval names the site. `ARAXIA_ALLOW_NO_TTY` and `ARAXIA_ALLOW_RECORDED_PRESENCE` are read only by `dist/araxia-test.mjs`, which is not what is installed or published. The hook guards any command that sets an `ARAXIA_` variable or runs `araxia setup`, `pair`, `forget`, `secret`, `hook` or `resume`, also through `node path/araxia.mjs`. | | `cli.test.ts`, `attacks.cli.test.ts` |
| The agent, running `araxia secret set` or `rm` on a name that is already stored | Nothing. It needs a terminal and an approval from a pinned key, because replacing a token changes whose identity an approved request acts as. A new name can be added freely. | | `attacks.cli.test.ts` |
| The agent, adding a guard rule | Add one. Adding a rule makes the gate stricter, so it needs no approval. | | |
| The mailbox operator (the site) | Lose, delay or drop a message. See ids, sizes and times. | Read, change, swap or replay a message, or approve anything. | `packages/core/test/mailbox.test.ts`, `packages/gate/test/mailbox.test.ts` |
| The site operator, as the source of the phone page | Serve a phone a page that shows one thing and signs the real action. | Get a signature on an action other than the one the gate built, because the gate checks the challenge against its own action. | Second half: `ask.test.ts`. First half: not tested. See below. |
| A web page in your browser, while the localhost page is open | Try to talk to the gate's local server. | Read the question or send an answer without the token in the URL fragment, use a wrong `Host` or `Origin`, or answer twice. | `local.test.ts` |
| Another user on the machine | | Enter the state folder or the band socket. | `state.test.ts`, `presence.test.ts`, `tests/test_server.py` |
| Someone who holds a receipt | Show it to others. Check it on `/verify`. | Use it again to run anything. The nonce was claimed when it ran, and a gate only accepts receipts for its own executor id. | `carry.test.ts` |
| The till on the demo site | Nothing real. It moves no money. | Know any key but the one pinned from the visit's own registration. | `till.test.ts` |

## The honest limit

An agent that can reach the same credentials another way can walk around any gate. This gate runs as you. To close it: have the harness enforce the hook (Claude Code's managed settings, or its sandbox with `~/.araxia` denied), keep secrets only in the gate's store and out of the agent's environment, and ideally run the gate as another user. The first `setup` on a machine is trust on first use: if an agent ran it before you did, it would still need your touch to make the key, but you would not know it had started.

The phone page comes from the site. A site operator who wanted to could serve a page that looks the same and shows something else. The gate would still refuse any signature that is not over its own action, so the attack is a lying display, not a forged approval. The laptop path serves the page from the program on your machine and prints its hash, and a phone does not check the hash. If that matters to you, approve on the laptop, or host the site yourself.

Presence is a weak signal that can only say no.

Pairing a phone to a site you do not control is trust on first use. A hostile site operator can answer the registration with a key of its own, because registration uses attestation `none` and every field in it can be forged. That key would then approve what the gate shows on the operator's page. The pair approval on your laptop names the site so you can see whose page this is. If you do not trust the host, approve on the laptop or host the site yourself.

The guard reads command text. It does not run the command. It cannot see what a program the agent writes will do, so inline code that builds a path from pieces, or any program that is not named by a rule and does something dangerous on its own, passes. The hook's timeout is 900 seconds with `onFailure: "block"`. We did not test in a live Claude Code session what it does at the timeout, so the guard stops its own work well before that.

## Attacks from the research notes

These are the attacks and warnings in the papers we read before building, with what Araxia does about each.

| Attack or warning | Source | What happens | Test |
|---|---|---|---|
| Decoy recipient, look-alike names, hidden characters in what is shown | Kodathala et al., "Approve What, Exactly?", arXiv:2610.21063 (their AB list) | A direction override, a zero-width character, a mixed-alphabet word, an unknown field or kind disables the approve button and the hidden characters are written out. Look-alikes within one alphabet (for example a capital I and a lowercase l) are not caught. | `page_safety.py`, `action.test.ts`, vectors |
| Substituting the call after approval, replaying an approval, stretching an approval | same | The challenge is the hash of the whole action and the gate rebuilds it. The nonce is claimed once. | `carry.test.ts`, `receipt.test.ts` |
| Padding the card with long text | same | Every field is shown in full, and a field that cannot be shown plainly blocks the button. We did not test very long text. | Not tested |
| An agent's own narration beside the signed fields makes it look safe | same, section 7.3 | The page shows the action's fields only. The hook does not pass the agent's description to the page. | `hook.py` (the page shows the resolved program and arguments) |
| Splitting one large action into many small ones | same | Not addressed. Each action is asked about on its own and Araxia has no limits across actions. | Not tested |
| Flooding the person with requests until one is approved without a look | same, section 7.6; Turan, arXiv:2606.08919 | One question is open at a time. Two refusals in a row pause asking for five minutes. A tired person can still approve a bad one. We did not measure that. | `ask.test.ts` |
| Commands a gate does not recognise as risky | Weng, "What You Approve Is What Executes", arXiv:2606.02668 | A command that matches no rule passes without a question. Unreadable commands and programs that are not on `PATH` count as guarded. Abuse of an ordinary program that no rule names is not seen. | `guard.test.ts` |
| People read amount and payee and little else | Qin and Duan, arXiv:2601.16751 | The command, folder, git commit and changed files are the large fields. The rest (executor, expiry, nonce) is enforced by the gate, not left to the reader. | `carry.test.ts` |
| Approval fatigue, 96.5% of edit requests approved | Chen, Zhu, Zheng, arXiv:2612.36092; Vance et al., MIS Quarterly 2018 | Not addressed beyond keeping the guarded list short. We did not run a study with people. | Not tested |
| Standing rules block less overreach than asking each time | Yan, arXiv:2608.27443 | Araxia has no standing rules for approvals. | |
| Replay of a recorded heart signal | Eberz et al., "Broken Hearted", NDSS 2017 | A recording passes. The bridge labels its own recordings `recorded` and the gate refuses them, but a real attacker who speaks Bluetooth is not labelled. | `tests/test_limits.py`, `presence.test.ts` |
| One compromised sensing layer defeats the check | Truong et al., PerCom 2014 | A compromised bridge can say READY. Presence can only refuse, so it never lets through anything the passkey did not. | `carry.test.ts` |
| Controlling the moment the check matters | Huhta et al., arXiv:1505.05779 | The gate checks presence once, right before it claims the nonce. A band that reads READY only then passes. Between ask and run the gate does not ask. | Not tested |
| Heart signals as identity | Schropp et al., Sensors 2026 | We do not use heart rate to identify anyone. Someone else wearing the band reads READY. | `tests/test_limits.py` |
| Relay of the radio | Truong et al. | A packet has no origin, so a relay looks possible. We did not build one. | `tests/test_limits.py` (the packet carries nothing about where it came from) |
| Steering inside what is allowed, with a false sentence that carries no instruction | Louck, Dvir, Stulman, arXiv:2609.11757 | Not addressed. A person shown a harmful command that is also a plausible one may approve it. Araxia shows the exact action and cannot say whether it is wise. | Not tested |
| Adaptive attacks beat prompt-injection detectors | Nasr, Carlini et al., arXiv:2510.09023 | No model or detector is in the trust boundary. The gate contains none. | |
| Corrupted agent memory or stored history | Patlan et al., arXiv:2503.16248 | The gate sees only the final command, so memory does not matter to what it shows. It does not make a bad command from corrupted memory look any different to the person. | Not tested |

## Attacks we thought of

| Attack | Result | Test |
|---|---|---|
| Edit a file between approval and run | The run is refused and the approval is spent. | `carry.test.ts`, `hook.py`, `scripts/walkthrough.py` |
| Replace the program or retarget its symlink | Same. | `plan.test.ts` |
| Put a script behind the command (`package.json` scripts, shebang, interpreter files) | The script text is shown and its hash is in the action. It is read again before the run. | `plan.test.ts` |
| Change `PATH`, `NODE_OPTIONS`, `LD_*`, `GIT_*` and similar | The variable is removed and named on stderr. | `plan.test.ts` |
| Move the wall clock back to stretch an approval | Waiting uses a monotonic clock, and an approval whose elapsed time is over the limit is refused. A clock moved forward fails the time check. | Not tested for the clock being moved back. `carry.test.ts` covers expiry. |
| Twelve processes using one approval | One wins. | `state.test.ts` |
| Ten requests to the till with one approval | One is paid. | `till.test.ts` |
| A secret placeholder that is not stored, or sits in the host name | Refused before sending. | `request.test.ts` |
| A redirect that would carry a secret elsewhere | Not followed. | `request.test.ts` |
| A receipt that is valid but for another machine | Refused. | `carry.test.ts` |
| DNS rebinding against the localhost page | Wrong `Host` is refused. | `local.test.ts` |
| A hostile mailbox swapping direction, number or mailbox | The message fails to open. | `packages/gate/test/mailbox.test.ts` |
| A command spelled so the guard's reader sees something else: `git $'push' --force`, `git push --forc{e,e}`, `/usr/bin/gi? push --force`, `env -S '...'`, `npx -c '...'`, `xargs`, `rm -Rf`, `rm --recursive --force`, `git push -d`, `corepack pnpm publish` | Words with a glob, a brace list or `$'...'` count as unreadable, so a rule's program with such an argument is guarded. Short and long flags are treated as the same flag. `env -S`, `npx -c` and `npm exec -c` read their string as a command. What `xargs` reads is treated as unknown arguments. Any unknown program that is handed a rule's whole command (`foo git push --force`) is guarded. | `attacks.guard.test.ts` |
| A script read from the wrong folder: `cd web && npm run ship`, `npm --prefix web run ship`, `npm -w web run ship`, `cd ops && bash release.sh`, an absolute script path with a decoy under the working folder | The reader follows `cd` (every folder the line could be in), `--prefix`, `-C`, `--cwd`, workspace flags (every package one or two levels down), and resolves absolute paths as they are. A `cd` to a folder it cannot compute guards a following `run`. | `attacks.guard.test.ts` |
| A file that sources itself sixty times, to hang the hook until its timeout | Each file and each package script is read once, and a line may read at most 400 command texts. Over that the command is guarded. | `attacks.guard.test.ts` |
| Grep and Glob over the state folder, or a search that starts above it | The hook is called for them. A search whose start is the state folder or a folder that contains it is denied. | `attacks.hook.test.ts` |
| A server that repeats a secret back percent-encoded, in form encoding, as base64 (alone or inside `user:secret`), base64url, hex or JSON-escaped | Each of those spellings is replaced by the secret's name in what the agent gets back. A server that transforms it any other way, such as encrypting it, still gets through. | `attacks.request.test.ts` |
| `/read-only/../admin`, `%2e%2e`, a backslash in the host part | The address is refused: a client folds dot segments before sending, and a backslash is read as a slash. | `attacks.request.test.ts`, `action.test.ts` |
| A payee written entirely in Cyrillic or Greek letters that look Latin | The approve button is withheld. A word made only of letters that look Latin in those alphabets is flagged. A real word in those alphabets uses other letters too and passes. | `attacks.webauthn.test.ts` |
| Order names such as `toString` or `__proto__` at the till, slot numbers over 999 at the mailbox | The till refuses a name it does not own and does not count it. The mailbox takes slot numbers up to nine digits. | `attacks.till.test.ts` |
| Wrong rp id, wrong origin, a create ceremony, a cross-origin frame, missing flags, a challenge for another action, a duplicate key in the client data, a swapped credential id, trailing bytes, expired or future approvals, other spellings of a receipt | Each fails its own check. The checks held when attacked. | `attacks.webauthn.test.ts`, `attacks.carry.test.ts` |
| Many requests at the demo till | Limited per hashed address and for all visitors. | `site/test/limits.test.ts` |

## Not covered

A window of microseconds remains between the last comparison and `exec`. The environment scrub also removes `GIT_ASKPASS` and `GIT_EDITOR`, which some people use. Windows is not supported for presence. A deep `ARAXIA_HOME` can exceed the length of a Unix socket path, and the bridge says so in a plain error.
