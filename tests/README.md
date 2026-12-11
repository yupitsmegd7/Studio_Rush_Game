# Studio Rush verification

The Node 24 runner creates fresh rooms, uses a verified presenter session and gives every participant a separate cookie. It deletes only the rooms it created. The local adapter models the Sites identity gateway using random test-only cookies for two organisers and an unrelated account. This adapter never enters the production bundle.

Run `node tests/run-local.mjs smoke` to use disposable sessions and storage. Run `node tests/admin-browser.mjs` with Chromium to exercise the two organisers in isolated browser contexts. A separately authorised hosted test harness can provide a presenter session in the private STUDIO_RUSH_PRESENTER_SESSION environment variable. Keep credentials out of reports and terminal output.

The default destination is the published Studio Rush origin. Set `STUDIO_RUSH_URL` to the local server address for a loopback test. For loopback, set `STUDIO_RUSH_DB` to the same file-backed SQLite database used by the server. Each checkpoint then opens that file read-only and checks the persisted records automatically. The result includes the number of rounds, submissions, distinct submitters and accepted correct answers observed. Local SQLite cannot measure deployed D1 behaviour.

The local wrapper builds on the same HTTP suite. Build the Worker first, then run `node tests/run-local.mjs smoke` or `node tests/run-local.mjs load`. The wrapper creates a fresh private, file-backed database and a temporary presenter credential, checks room-scoped tables after cleanup, and removes the temporary database directory. Use `STUDIO_RUSH_REPORT` to retain metrics outside the checkout.

`node tests/room-features.mjs` upgrades a populated v10 fixture and tests workbook validation, nine-round banks, tied scores, nonrepeat prize winners, voids and early room closure. `node tests/quiz-import-browser.mjs` downloads the actual Excel template, uploads it through the presenter desk and exercises the live leaderboard and early finish in five independent browser sessions.

## Workloads

- **Smoke** runs seven presenter-led rounds with eight independent sessions. It covers incorrect retries, repeat-winner rules, a void and rerun, timeout with no winner, explanation visibility, export and manual prize distribution. A second room tests a presenter cancellation racing a submission and submissions dispatched on either side of the estimated deadline.
- **Seven** runs the paced public smoke path. Presenter, projector and participant event observers are ready before controls advance. Authoritative reads provide a fallback for a delayed event. A countdown check that cannot reach the server before opening is explicitly listed as inconclusive. On the public origin, **smoke** uses this path and then checks cancellation and deadline races.
- **Load** repeats each of 2, 10, 50, 100, 150 and 250 participants twice. Each run opens a participant stream per player plus one presenter and one projector. Requests are released together on the client. The 100-person run alternates correct and incorrect options. `STUDIO_RUSH_SIZES` and `STUDIO_RUSH_REPEATS` can select a shorter run.
- The runner counts expected `ROUND_CLOSED` responses separately from transport errors, storage failures and unexpected application errors. Elapsed client time uses a monotonic clock. The report distinguishes submission and winning-response RTT from estimated time to server acceptance and estimated server-lock-to-SSE receipt. Offset estimation uses a state request midpoint. Half that request's RTT is reported as uncertainty. D1 lock-wait metrics require provider telemetry.

## Direct hosted storage checks

Use the Studio Rush site's database viewer while the runner waits at each `DB_CHECKPOINT`. Select the named DB binding. Read the `rounds`, `submissions`, `receipts` and, for a cancellation, `void_history` tables. Page through results and filter locally to the exact room and round IDs printed by the runner. No access to participant session material is needed.

1. Find one round row for the room and round number. Match the current round ID. Check the winning participant and winning submission against the checkpoint. A round with no winner has both winner fields empty.
2. Count submission rows for that round. Each participant ID appears at most once. Multiple participants can answer correctly and at most one receipt records `WON`. The persisted count equals the counter on the round.
3. In a winning round, compare the winning participant, submission, acceptance time and response duration against the winning receipt and export. Each response duration is within the 30-second window. A paused clock excludes time spent paused.
4. Match each accepted submission to a receipt for that participant and idempotency key. Winner duration equals the accepted timestamp minus opened timestamp. Voiding removes active submissions, clears the winner, and retains the previous winner in the audit row.
5. Enter `verified` at that checkpoint only after checking the actual records. Omitting `--db-checkpoints` leaves hosted database verification explicitly unconfirmed. The test then cleans up the room.

Set `STUDIO_RUSH_DECODE_QR=1` during smoke testing to rasterize the QR served by the room endpoint and decode it back to the expected participant URL. This check uses Python 3, PyMuPDF and ZBar. A camera rehearsal still covers the auditorium's projector brightness, viewing angles and Wi-Fi.

Each cohort records join, open-stream, open-question and locked-stream outcomes, with per-participant response status and elapsed time. Transport failures include the exception, nested cause and stack. A failed cohort keeps its storage checkpoint and cleanup, then the runner proceeds to the next requested size. Server-Timing fields are optional. The SQL statement execution metric and total application processing duration are separate from client RTT and database lock wait time.

For a pooled HTTP/2 load run, set `STUDIO_RUSH_HTTP2=1` and use the same `load --db-checkpoints` command. The optional test transport needs Python 3 and a system libcurl with HTTP/2 and TLS. It inherits the usual libcurl proxy and trust settings and verifies the protocol actually negotiated for every HTTP response. Its multi handle multiplexes independent session cookies, long-lived SSE and ordinary submissions. Non-HTTP/2 responses become explicit failures. The JSON records the negotiated version, completed response headers, new connections, cancellations and transport errors. A pooled load generator models a single shared network origin; physical devices negotiate their own connections.
