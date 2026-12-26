# araxia

`araxia` is a small program that runs on your own machine. When a coding agent wants to do something that can hurt (deploy, publish, force-push, drop a table, send a request with a secret), araxia shows you the exact action and waits for your fingerprint. It carries the action out only if the signature checks against a key you pinned, and only once.

It needs Node 22 or newer and has no dependencies. The mailbox for phones is a separate server (see `site/`); the laptop path needs nothing but this program.

## Run it

```
npx -y https://github.com/kushwahaamar-dev/araxia/releases/latest/download/araxia.tgz setup
```

`scripts/pack.sh` builds `release/araxia.tgz` (one bundled file plus the approval page). I ran `npx -y` against a tarball served over http from an empty folder and it printed `Not set up. Run: araxia setup`. Nothing was left in that folder.

## Commands

All of these were run for this README, with a scratch `HOME` and Chrome's virtual authenticator standing in for the fingerprint sensor. See "What was tested".

| Command | What it does |
|---|---|
| `araxia setup [--port N] [--hook yes\|no]` | Opens a page on `http://localhost:PORT`, you touch the sensor to make a key, then touch once more to prove it signs. Offers to add the Claude Code hook. Needs a terminal. |
| `araxia pair --site https://...` | Prints a QR code. The phone makes a passkey and sends the public key back through the mailbox, encrypted. If a key is already pinned, an existing key has to approve the pairing first. |
| `araxia run [--via local\|phone] -- cmd args...` | Shows the argument list, folder, git commit and changed files. Waits. Checks again that nothing changed. Runs that argument list without a shell. The exit code passes through. |
| `araxia request METHOD url [-H 'Name: value']... [--data text\|@file]` | One exact HTTP request. `{{NAME}}` placeholders are filled from the secret store at the last moment and shown by name only. Redirects are not followed. |
| `araxia secret set\|list\|rm NAME` | `set` reads the value from standard input, never from arguments. |
| `araxia hook` | The Claude Code `PreToolUse` hook. |
| `araxia log` | What was asked, approved, refused and run. Lists approvals that were used but never reported finished. |
| `araxia verify <receipt, file or nonce>` | Runs every check against the pinned keys and prints each result. |
| `araxia guard list\|add\|rm RULE` | The commands that need approval. `rm` needs an approval. |
| `araxia resume` | Lets the agent ask again after two refusals in a row paused it for five minutes. Needs a terminal and your fingerprint, because any program can open a terminal. |
| `araxia repair` | Copies the program again and rewrites the Claude Code hook, for example after `brew upgrade node` moved the node the old hook named. |
| `araxia export <receipt, file or nonce>` | Prints a file that the site's `/verify` page can open: the receipt and the pinned key it was signed by. |
| `araxia presence required\|off` | Turns the band check on or off. Turning it off needs a terminal and an approval. |
| `araxia status`, `araxia hash`, `araxia forget --yes` | Summary, the approval page's SHA-256, and delete everything (an existing key must approve, and the Claude Code hook is removed). |

Exit codes: the command's own code when it ran, 3 when you said no or asking is paused, 4 for everything else that stopped it.

A real prompt, as the agent's terminal prints it (the page opens at the link):

```
  Run a command

  Command, one argument per line:
      /bin/echo
      hello there
  In folder:
      /private/.../work
  Git commit:
      none
  ...
Open this on this computer and touch the sensor:
  http://localhost:42039/approve#local.gO8Ea86z7V...
  The page file's SHA-256 is eca4bc0219bb89cef6ee6db13b8bbd0cd19e3ac8c0bb83c75cc1eb6886c0e067
araxia removed from the environment: GIT_ASKPASS, PYTHONSTARTUP, GIT_EDITOR, PYTHONPATH
```

And `araxia log` after a session:

```
asked    run /bin/echo hello there
approved run
ran      run /bin/echo hello there
finished exit 0
asked    run /bin/echo never
refused  not on a Friday
asked    run /bin/echo never2
refused
paused   until 11:16 UTC
```

## What is checked, in order

The gate builds the action itself, then checks the answer against that action, never against what came back: the credential is one it pinned, the rp id and origin are pinned, the type is `webauthn.get`, the challenge matches its own action, user present and verified, the signature (ES256, RS256 or EdDSA, under the algorithm the key was pinned with), and the time. The checks live in `@araxia/core`. Then, in the gate: presence if required, the nonce is claimed by exclusive file creation, the machine is looked at once more, and the command runs.

The approval page computes the challenge from what it shows. It does not take a digest from anyone. If the action contains something it cannot show plainly (an unknown kind, an extra field, control or direction-changing characters, mixed alphabets in a word, a non-ASCII address) the approve button is disabled and every field of what was sent is shown with the hidden characters written out as `[U+202E]`. The page's SHA-256 is printed whenever the gate opens it, and written in `approve.sha256`. The page is one file with a content security policy that allows only its own script and style and no outside address.

## What makes the approved thing differ from the executed thing, and what is done about it

| Difference | What the gate does |
|---|---|
| `PATH` changes, a program found in a different place | The program is resolved to an absolute path before you see it, through absolute `PATH` entries only. That path is shown and that file is run. Aliases and functions do not exist, because no shell is used. |
| A program replaced or a symlink retargeted between ask and run | The real path, size, modification time and inode are recorded and compared right before the run. A changed program is not run and the approval is spent. |
| `package.json` scripts, `pre` and `post` scripts, `npm install` lifecycle scripts, script files an interpreter reads, shebang scripts, a Makefile | The script text (or path) is shown and its SHA-256 is in the action. It is read again before running. `npx`, `dlx` and `bunx` say that a package is fetched from the registry, which cannot be pinned. |
| A file edited after you looked | The git commit, the list of changed files and a hash of each changed file are compared again right before the run. |
| Environment variables | Variables that load other code or change trust are removed and named on stderr: `NODE_OPTIONS`, `LD_*`, `DYLD_*`, `PYTHON*`, `RUBYOPT`, `PERL5*`, `BASH_ENV`, `GIT_*`, `npm_config_*`, certificate and Java options, and relative `PATH` entries. This also removes `GIT_ASKPASS` and `GIT_EDITOR`, which some people rely on. |
| The folder is a symlink that moves | The real path is shown and the run is refused from any other folder. |
| Git's own config running programs (`core.fsmonitor`) | The gate's git calls switch that off and use a fixed git binary. |

A window of microseconds remains between the last comparison and `exec`. Closing it needs `fexecve`, which Node does not offer.

## One question at a time, many processes, crashes, clocks

- An ask lock (a folder, created atomically) lets one process show a question at a time. The question is built after the lock is taken, so its five minutes start when you can see it. A lock whose owner died, or that was held far too long, is taken over. Release is a rename, so nobody can see a half-removed lock.
- The nonce is claimed before the machine is checked and before the command starts, by creating a file exclusively. Twelve separate processes racing for one nonce gave one winner. A claim is never released. If the process dies after claiming, that approval is spent, and `araxia log` lists it as used but not finished.
- Waiting uses a monotonic clock. After the answer, the monotonic time since the question must still be inside the limit, so moving the wall clock back cannot stretch an approval. Moving it forward past `until` makes the receipt fail the time check.
- Two refusals in a row pause asking for five minutes. A paused gate denies immediately without opening anything.

## The localhost page and a hostile web page

The server listens on 127.0.0.1 only. It answers only requests whose `Host` header is exactly `localhost:PORT`, which stops DNS rebinding. The question and the answer need a random token that travels in the URL fragment, so another site cannot read it. Answers also need the page's own `Origin`, JSON content type, a body under 64 kB, and arrive once. `Sec-Fetch-Site` must be same-origin when the browser sends it. These are all in `test/local.test.ts`.

## The mailbox

`PUT /api/box/:id/:n` (create only, 32 kB, 15 minutes) and `GET /api/box/:id/:n?wait=25`. Messages to the phone use even numbers and the reply is the next odd number. Every message is AES-GCM sealed with the direction, number and mailbox id as authenticated data, so the mailbox cannot swap, replay or edit messages, and it sees only random ids, sizes and times. A reply that does not decrypt ends the question. `src/box.ts` is the client; `src/memory-box.ts` is an in-memory server with the same interface, used by the tests, which also serves the page.

There is no Web Push in this build. The phone page stays open and keeps asking the mailbox, and each question comes with its own link and QR code (`/approve#SECRET.N`). A server may hold a question open for up to 25 seconds. One that answers at once, like the hosted site, is asked every 1.5 seconds at first and every 5 seconds later. The page keeps asking through a lost network, and after ten quiet minutes it stops until you touch it or come back to it.

## The Claude Code hook

`araxia setup` shows these lines before adding them to `~/.claude/settings.json`:

```json
{ "hooks": { "PreToolUse": [ { "matcher": "Bash|Monitor|Read|Grep|Glob|Write|Edit|MultiEdit|NotebookEdit",
  "hooks": [ { "type": "command", "command": "<node>", "args": ["<home>/.araxia/bin/araxia.mjs", "hook"],
               "timeout": 900, "onFailure": "block" } ] } ] } }
```

`onFailure: "block"` matters. Without it, Claude Code 2.1.358 ran the command when the hook's program was missing, and its documentation says the same of a hook that times out. With it, the command was refused.

The hook parses the command with its own shell reader (quotes, `;`, `&&`, `|`, subshells, `$( )`, backticks, heredocs, process substitution, redirects) and checks every simple command inside it against your rules. It looks through `sudo`, `env`, `time`, `nohup`, `xargs`, `find -exec`, `npx`, `npm exec`, `dlx`, `sh -c`, `eval`, `source`, script files read by shells, the bodies of `package.json` scripts, git aliases (from your git config and from `git -c alias.x=...`), assignments that change `PATH` or load code, and aliases or functions it cannot see (a command that is not a program on `PATH` and not a shell builtin is guarded). It also reads a program that is run by its path (a script with a shebang is read as its shell or interpreter would), the recipes a `make` target would run, the code an interpreter is given on the command line, in a here-document or through a pipe from `echo`, `printf` or `cat`, and a rule's command inside any quoted argument of a program it does not know (`ssh host 'git push --force'`). Rules match the spellings the tools accept: the start of a long option (`git push --del`), the start of an npm command name (`npm pub`), `vc` for `vercel`, `--target production` for `--prod`, and `docker buildx build --push` for `docker push`. Anything that cannot be read to the end, or takes longer than three seconds to read, counts as guarded. `test/guard.test.ts` holds about 70 phrasings that must wait and 24 that must pass.

For a guarded command the hook builds a `run` action (one literal command becomes its argument list, anything else becomes `bash -c '<the whole text>'`), waits, and then answers `allow` with the command rewritten to `araxia run --ticket N`. That command checks the receipt again, claims the nonce, looks at the machine again and runs exactly the approved argument list. A refusal answers `deny` with your note. File tools are denied access to araxia's state folder, including through symlinks.

## The honest limit

An agent that can reach the same credentials another way can walk around any gate. This one runs as you. An agent with a shell outside the hook can edit `~/.araxia/config.json` and pin its own key, read `secrets.json`, or replace the copy of the program the hook points to. To close that: have the harness enforce the hook (managed settings, or Claude Code's sandbox with the state folder denied), keep secrets only in the gate's store and out of the agent's environment, and ideally run the gate as another user. `setup`, `pair`, `forget`, `resume` and removing a rule need a terminal and, once a key exists, an approval by that key (`resume` needs the approval whatever else is true). That stops a script in the agent's shell from doing them. It does not stop the agent from editing files directly.

## What was tested

`npm run check` runs types, lint and the vitest suites (core 184, form 3, gate 349, site 80). `npm run test:browser -w @araxia/gate` runs these in Chrome (Python Playwright 1.58 with CDP virtual authenticator, no real Touch ID):

- `local.py` (10 checks): setup through the localhost page, approve and run, refuse with a note, the pause after two refusals, three simultaneous asks answered one at a time, `araxia log`, and `araxia verify` of a stored receipt.
- `phone.py` (9, and 12 with `short`): an iPhone 13 sized browser pairs through the link, signs, approves and refuses through the in-memory mailbox, loses its network, reloads, lets a question run out, and is left open for ten minutes.
- `hook.py` (14): the hook driven with the JSON Claude Code sends. A harmless command passes with no output, a guarded one is approved and rewritten, the rewrite runs once and the second try is refused, a chain is shown whole, a file edited after approval blocks the run and spends the approval, a refusal denies with the note, file tools are denied the state folder.
- `page_safety.py` (12): direction override, zero-width space, mixed alphabets, unknown kind, extra field and expired request each leave the approve button disabled.

`claude_session.py` (10) is run on its own, because it needs a logged-in `claude`. It starts real Claude Code sessions in a throwaway repository with permission prompts switched off and checks that `git push --force` waits for the person, whether the agent, a sub-agent, a background command or the Monitor tool runs it.

I broke each of these once and watched the tests fail, then restored them: skipping answer verification, a nonce claim that always succeeds, the Host check, the git commit comparison, the changed-file comparison at run time, shell unwrapping in the guard, and the page's button lock.

Not checked here: real phones, real Touch ID, Safari and Firefox, a real band for presence, and other agents than Claude Code. With `presence` set to `required` the gate asks the band's bridge over `<state>/band.sock` (see `docs/band.md`) before it carries anything out. That path is tested against the real Python bridge playing a recording, not against a band.

## Files

`src/` is the gate. `page/` is the approval page (built with esbuild into the committed `approve.html`; `approve.sha256` holds its hash). `../form` has the shared look. `test/` has the vitest suites and `test/browser/` the Chrome scripts. State lives in `~/.araxia` (or `$ARAXIA_HOME`) with mode 0700, and nothing in it is ever printed.
