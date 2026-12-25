# The band that keeps reporting a pulse

A Fitbit Air that you take off keeps sending a heart rate. It does not stop, it does not send zero, and it sets no flag. It repeats the last number it measured once a second for as long as the Bluetooth connection stays up. In our capture that was 168 seconds of the same number, until we stopped recording.

So "packets are arriving" says nothing about whether anyone is wearing the band. A band on a desk looks the same as a band on a wrist. The only difference is that a worn band's number keeps changing.

Araxia's optional presence check uses that difference. This page covers the rule, the measurements behind it, and what it cannot do.

## The rule

The bridge (`bridge/`) reads the band over Bluetooth and keeps track of when the number last changed. It reports one of five states:

- READY: the number changed within the last 15 seconds.
- WARMING: just connected, no change seen yet, and fewer than 15 seconds have passed.
- FLAT: the number has stayed the same for 15 seconds or longer. We read that as off the wrist.
- SILENT: connected, but no packet for 3 seconds.
- OFFLINE: not connected, or silent for 10 seconds.

The gate asks over a Unix socket on the same machine (`~/.araxia/band.sock`, folder mode 0700, socket mode 0600). The answer is a state and two durations. It contains no heart rate, and nothing leaves the computer. The gate treats anything other than READY as a refusal. It cannot use the band to approve anything.

`python -m bridge.main --replay capture/hr_worn_4.jsonl` plays a recording instead of a band. Every answer in that mode says `"source":"recorded"`, and the gate refuses those unless `ARAXIA_ALLOW_RECORDED_PRESENCE=1` is set, which only the test build `dist/araxia-test.mjs` reads. The installed program ignores it.

## The measurements

We have three captures from one wearer, each a few minutes long, and one open dataset: 66 people wearing a Fitbit Charge 6 during a 30-minute study session (QoL_Stress, PhysioNet, CC BY 4.0). The Charge 6 is a different watch from the Air, but it sends integer heart rates about every two seconds, like the Air. The study sessions were sedentary: a relaxation video, a game and a Stroop task.

Three numbers matter for each limit. How long after removal the bridge says FLAT. How often it says FLAT while the band is worn. And the longest time a worn band repeats one number.

Everything between the markers below is printed by `python -m analysis.measure`, and a test fails if this page and the script disagree. "Worn time refused" is the share of worn time that lies past the limit, so a check made at a random moment of wear would be refused that often. "Mean wait after removal" assumes the band comes off at a random moment of wear.

<!-- measurements:begin -->
Fitbit Air captures, one wearer. Rule: a value unchanged for the limit means off the wrist.

| Capture | Packets | Span (s) | Worn time measured (s) | Longest time between value changes (s) |
|---|---|---|---|---|
| Worn | 191 | 192 | 189 | 7.1 |
| Taken off | 177 | 178 | 6 | 4.0 |
| Put back on | 58 | 58 | 36 | 15.1 |

| Limit (s) | Worn seconds past the limit (of 231) | Taken off: FLAT after last change (s) |
|---|---|---|
| 6 | 12.4 | 6.1 |
| 8 | 7.2 | 8.1 |
| 10 | 5.1 | 10.1 |
| 12 | 3.1 | 12.1 |
| 15 | 0.1 | 15.1 |
| 20 | 0.0 | 20.2 |
| 30 | 0.0 | 30.3 |

After its last value change the taken-off capture repeats one number for 168 s, until the capture ends.

With the 15 s limit the worn capture first reads READY 0.8 s after its first packet, and the put-back-on capture 21.2 s after its first.

Fitbit Charge 6 recordings of other people, same rule applied to completed stretches.

66 wearers, 32.3 hours of completed value stretches, 36367 stretches, longest 77 s.

| Limit (s) | Worn time refused | Alarms per hour | Wearers alarmed | Mean wait after removal (s) |
|---|---|---|---|---|
| 6 | 11.02% | 80.4 | 66 of 66 | 3.7 |
| 8 | 6.89% | 45.5 | 65 of 66 | 5.6 |
| 10 | 4.56% | 27.5 | 63 of 66 | 7.4 |
| 12 | 3.15% | 18.2 | 59 of 66 | 9.4 |
| 15 | 1.87% | 10.3 | 53 of 66 | 12.3 |
| 20 | 0.86% | 4.3 | 40 of 66 | 17.2 |
| 30 | 0.22% | 0.9 | 18 of 66 | 27.2 |

Adaptive rule against the fixed rule, same people, matched on the mean wait.

| Alpha | Mean wait (s) | Adaptive refuses | Fixed refuses at that wait | Cut | 95% interval | Even wearers | Odd wearers |
|---|---|---|---|---|---|---|---|
| 0.1 | 7.1 | 4.55% | 4.92% | 8% | 5% to 10% | 8% | 7% |
| 0.03 | 11.8 | 1.66% | 2.05% | 19% | 14% to 23% | 19% | 20% |
| 0.01 | 16.1 | 0.72% | 1.00% | 28% | 22% to 34% | 29% | 28% |
| 0.003 | 20.9 | 0.32% | 0.51% | 36% | 28% to 45% | 36% | 36% |
<!-- measurements:end -->

### What the numbers say

The first version of this project used a limit of 8 seconds. It was chosen from the wearer's own capture, where the longest worn stretch was 7.1 seconds. That capture is only 189 seconds. With 66 other people the 8 second limit refuses 6.89% of worn time and alarms 45.5 times per hour of wear, and 65 of 66 people trip it at least once. Even the same wearer's put-back-on capture has a worn stretch of 15.1 seconds, which the 8 second limit would have called off-wrist.

We moved the limit to 15 seconds. That refuses 1.87% of worn time in the larger set, and the mean wait after removal is 12.3 seconds. The rule we used to pick it was that no more than about 2% of worn time should be refused. 20 seconds would cut that to 0.86% but the mean wait would be 17.2 seconds. The price of a longer limit is a longer window after removal in which the band still reads READY.

Two things we do not know. The Air may behave differently from the Charge 6 for other people, since we have only one Air wearer. And the exact moment of removal in our capture was not recorded. We time the wait from the last value change, and the removal happened at or after it, so the true wait is somewhat shorter than the table.

A refusal for a worn band costs a few seconds, because the number moves again soon and the gate can ask again. A late FLAT after removal is the failure that matters, so we did not pick the longest limit that looked tidy.

## Could a smarter rule do better?

We tried one. Some people's heart rate sits still for longer than others. A sequential test uses that: from the last 15 minutes it estimates how often this wearer's number repeats, then raises the alarm when a flat stretch this long would have probability below alpha for them. A flat-prone wearer gets a longer limit, a restless one a shorter limit. It starts at 15 seconds until it has seen 20 stretches.

To avoid fooling ourselves, the adaptive rule is compared with the fixed rule at the same mean wait, since either rule can look better by waiting longer. The table above gives the intervals from resampling wearers 1000 times and the result for the even-numbered and odd-numbered wearers separately. The first look at these numbers came before we fixed the comparison, so this is not a clean pre-registered test.

The adaptive rule refuses 19% to 36% less than the fixed rule in the useful range, and the intervals stay above zero. That is real but modest. We said beforehand that we would adopt it only if it refused at least half as much at the same wait. It does not, and it adds state that has to be learned, plus a cold start. We kept the fixed 15 second rule.

What would change this: recordings from several people wearing an Air, with the moment of removal logged.

## What it cannot stop

Each item has a test in `tests/test_limits.py`.

- A replayed pulse. Packets from an old recording, sent again with new times, read READY (`test_a_replayed_recording_reads_ready`). The recorded-mode label only covers our own player, not an attacker who speaks Bluetooth.
- A made-up pulse. A random walk, or two numbers taking turns, reads READY (`test_a_made_up_heart_rate_reads_ready`, `test_two_numbers_taking_turns_read_ready`). The check asks whether the number moves, not whether it is a heartbeat.
- Someone else wearing it. All 66 other wearers read READY for at least 85% of their time and 97% on average (`test_sixty_six_other_wearers_all_read_ready_nearly_all_the_time`). Nothing in a heart-rate number identifies who wears the band.
- Handing it over. A hand-over that takes less than 15 seconds is never noticed. One that takes longer shows FLAT while it lasts, and the new wearer is accepted as soon as the number moves (`test_a_hand_over_shorter_than_the_limit_is_never_noticed`, `test_a_hand_over_longer_than_the_limit_is_noticed_while_it_lasts`).
- Relaying the radio. A packet carries only a time and a number (`test_a_packet_carries_no_sign_of_where_it_came_from`). Our band needed no pairing to stream on a Mac (`capture/hardware_gate.md`), and the heart-rate characteristic offers plain notifications only (`test_the_heart_rate_characteristic_offers_only_plain_notifications`). That makes a relay look possible, but we did not build one, so this is an argument and not a measurement.

So presence is a weak signal that can only say no. It makes it harder to approve while the band is on a desk or after it was left behind. It does not prove that you are the person at the keyboard.

## What we could not check

- Other Fitbit Air units, other firmware, other wearers.
- Movement. The study data is sedentary and the captures are of a person sitting.
- The Bluetooth reader (`bridge/band.py`) was not run in this build. Tests cover everything above it: the rule, the socket, the recorded player and the TypeScript client against the real Python process.
- A band that moves on its own, for example on a vibrating surface. We do not know what its number does.

## Files

- `capture/hr_worn_4.jsonl`, `hr_offwrist.jsonl`, `hr_rewear.jsonl`: the raw captures, one packet per line.
- `analysis/data/qol-fitbit-hr.json`: the other people's readings, reduced to anonymous numbers, seconds and bpm. `python -m analysis.fetch_external` rebuilds it and checks the source file's SHA-256.
- `capture/band-recordings.json`: the same three captures with the detector's answer at each packet, plus counts from the other 66 people, for the `/band` page. The field descriptions are in the file under `fields`. `python -m analysis.export` rewrites it, and a test fails if it is out of date.
- `packages/gate/src/presence.ts`: the gate's client.

The other recording is: Calvo, Cejudo and Martin, QoL_Stress 1.1.0, PhysioNet, https://physionet.org/content/qol-stress/1.1.0/, CC BY 4.0. We reduced it as described above.
