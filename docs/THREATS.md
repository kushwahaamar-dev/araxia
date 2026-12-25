# Threats

Who can do what, and what we found when we tried the attacks from the research we collected. "Test" names the test that shows the result. "Not tested" means we reasoned about it and ran nothing.

## What Araxia is built to stop

An agent asks to run a command or send a request. A person approves the exact action with a passkey. The machine that carries it out checks the signature against a key it pinned, runs exactly what was shown, once, and keeps a receipt. The server in the middle is a mailbox that holds sealed messages.

## Who can do what

| Who | Can | Cannot | Test |
|---|---|---|---|
| The agent, using the hook or `araxia run` | Ask. Say no is one tap, so it can be refused with a note. | Approve, change what was approved, run something else under an approval, use an approval twice, or reach the state folder through Claude Code's file tools. | `carry.test.ts`, `hook.py`, `cli.test.ts` |
| The agent, with a shell outside the hook | Edit `config.json` and pin its own key, read `secrets.json`, replace the program copy in `~/.araxia/bin`, call a program the rules do not name. | Nothing here stops it. Araxia runs as you. | Not tested. This is the main limit, see below. |
| The agent, running `araxia setup`, `pair`, `forget`, `resume` or `presence off` | Nothing through the normal commands without a person at a terminal. Once a key exists, pair, forget and removing a rule or presence also need an approval from that key. | | `cli.test.ts` ("refuses setup when nobody is at a terminal", "needs a person at a terminal to turn off") |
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
| Many requests at the demo till | Limited per hashed address and for all visitors. | `site/test/limits.test.ts` |

## Not covered

A window of microseconds remains between the last comparison and `exec`. The environment scrub also removes `GIT_ASKPASS` and `GIT_EDITOR`, which some people use. Windows is not supported for presence. A deep `ARAXIA_HOME` can exceed the length of a Unix socket path, and the bridge says so in a plain error.
