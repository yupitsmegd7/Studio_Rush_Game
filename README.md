# Studio Rush

Studio Rush is the live quiz used by the **OpenAI Student Collective at KIIT**. Students answer on their phones, presenters control the room, and a separate projector view shows the game to the audience. Each of the seven rounds awards a win to the first eligible player whose correct answer the server accepts.

[Play Studio Rush](https://studio-rush-kiit.gouravduttagd7.chatgpt.site/) · [Join with a PIN](https://studio-rush-kiit.gouravduttagd7.chatgpt.site/join) · [Open the presenter desk](https://studio-rush-kiit.gouravduttagd7.chatgpt.site/presenter)

## Play as a student

1. **Join while the lobby is open.** Scan the projected QR code, follow the presenter's join link, or enter the six-digit game PIN on the home page. Students can play without a ChatGPT account.
2. **Pick a nickname and avatar.** Use a name unique to that room, up to 22 characters. Select **Join room**. The lobby shows your PIN and player count. You can change your avatar there before the game starts.
3. **Choose one answer per round.** After a three-second countdown, the question opens for up to 30 seconds. Tap one of the four labelled answer tiles. A wrong answer uses your attempt for that round. A correct answer locks the round as soon as the server accepts it. Network travel time can affect which answer arrives first.
4. **Watch the reveal.** The presenter reveals the winner and recorded response time, then the correct answer and its explanation. If time runs out without a correct answer, the round has no winner.
5. **Reconnect in the same browser.** Keep your original game tab. If the connection drops, let it reconnect or reload that tab. The app restores your room session and checks the status of a pending submission. A different browser profile has a separate player identity.

## Run a room as a presenter

### Set up and admit players

1. Open the presenter desk and choose **Sign in with ChatGPT**. Gourav Dutta and Ashmit Avash each use their own approved, verified account. If the desk offers **Switch account**, choose the account associated with your organiser email.
2. For a new event, set **Allow repeat winners** before selecting **Create room**. It is enabled by default. Clear it to make a previous winner ineligible for further wins in that room. They can still follow the remaining questions.
3. To take over an existing session, select its PIN under **Quiz rooms**. Either authorised presenter can reopen any unexpired room, run rounds and manage results.
4. Share the PIN or use **Copy join URL**. **Open projector** opens the audience display in a separate tab. Move that tab to the shared screen and select **Enable audio** there for countdown and winner sounds. **Mute audio** turns them off on that device.
5. Check the lobby roster before starting. Use the **×** next to a nickname and confirm to remove that participant. The room tracks total players and recently connected players separately. New players can join until the first round starts.

### Control the seven rounds

| Situation | Presenter control | What the room sees |
| --- | --- | --- |
| Everyone is ready | **Start round 1** or **Start next round** | The countdown, then the question and four choices. |
| You need to interrupt a countdown or open question | **Pause round**, then **Resume round** | The clock freezes and resumes with the remaining time. Recorded answers stay in place. |
| The first correct answer arrives or the timer expires | **Reveal winner** | The winning nickname and response time, or a no-winner message. |
| You are ready to discuss the question | **Show explanation** | The correct choice and the teaching explanation. |
| The explanation is complete | **Continue**, then **Start next round** | A waiting screen before the next countdown. After round seven, use **End game and show results**. |
| An attempt needs to be cancelled | **Void round** and confirm | The attempt loses its official winner and submissions. **Re-run this round** starts a fresh attempt of the same question. **Skip voided round** moves on, or **End game** finishes a voided seventh round. |

During play, **Game control** shows the question, time remaining, room PIN, connected players and answers received. The projector follows each transition automatically and has read-only access. Use the student join link or QR code when inviting players.

### Record prizes and export results

On **Final results**, each round shows its outcome. A winning row includes the nickname, response time and prize status. After an organiser delivers a prize, choose **Mark distributed**. Use **Mark pending** to correct an entry. Both presenters see the same record. Prize delivery itself is manual.

Choose **Export CSV** to download `studio-rush-winners.csv`. It contains the room ID, round number, question ID, winner ID and display name, server acceptance time in UTC, response duration in milliseconds and distribution status. Export again after recording deliveries to get the latest statuses. **Rooms expire seven days after creation**, so save the final CSV within that window.

## Build and rehearse locally

Use **Node.js 24**, npm and Bash. The Worker build uses Node's standard library and the bundled QR encoder. These commands build the Worker and run a local game from the checkout.

```bash
npm run build
npm run validate
node tests/run-local.mjs smoke
```

The build writes the Worker to `dist/server/index.js` and copies the hosting manifest and SQL migrations into `dist/`. The smoke command starts a loopback server with temporary SQLite storage. It plays all seven rounds and checks submissions, timeouts, voids, prize tracking and CSV export.

For an interactive rehearsal, build once, then start the loopback adapter in a terminal.

```bash
STUDIO_RUSH_PORT=8787 STUDIO_RUSH_FIXTURE_TOKEN=local-rehearsal node tests/sqlite-server.mjs
```

Open `http://127.0.0.1:8787/`. To use the presenter desk locally, use your browser's developer tools to add a cookie named `fixture_session` with value `local-rehearsal` and path `/` for that loopback site. Open `http://127.0.0.1:8787/presenter` and create a room. Join from a separate browser profile to try the student view. The fixture identity belongs to this local test adapter. Press **Ctrl+C** to stop it and remove its temporary database.

| Additional check | Command |
| --- | --- |
| Presenter access policy | `node tests/presenter-policy.mjs` |
| Participant and presenter permissions | `node tests/roles.mjs` |
| Persistence, timing boundaries and room expiry | `node tests/sqlite-integrity.mjs` |
| Simultaneous submissions with 2 to 250 local players | `node tests/run-local.mjs load` |

The browser suites use Playwright and its Chromium browser. Install them locally with `npm install --no-save --package-lock=false playwright` and `npx playwright install chromium`. Run `node tests/browser.mjs chromium` for a multi-device game or `node tests/admin-browser.mjs` for the two-presenter scenario. On plain HTTP the two-presenter runner can miss the first countdown, or its request client can omit the secure participant cookie during the paused-round check. The two-presenter rehearsal for this release passed over HTTPS. The test guide covers the optional QR decoder, network workloads and database checks. [Test guide](tests/README.md)

## How the game works

The browser receives room updates through server-sent events and resynchronises after a disconnect. The server checks the room, round attempt, time window and player eligibility before it accepts a submission. A database constraint allows one recorded answer per player per numbered round. A trigger records the receipt and locks a winning round in the same transaction. Retrying the same request returns its existing receipt.

The hosted Worker uses the D1 binding `DB`. For presenter actions it checks the authenticated identity and verified email supplied by Sites against the private `PRESENTER_EMAILS` setting. Results and prize records live in the room database. This repository contains the source for published Sites version 10. Releases to the live URL are managed separately in Sites.

| Path | Contents |
| --- | --- |
| [ui/](ui/) | Participant, presenter and projector views, styles, sound cues and browser session handling. |
| [worker/](worker/) | HTTP routes, role checks, room transitions, live updates, winner processing and CSV export. |
| [worker/questions.json](worker/questions.json) | Seven questions with topics, four ordered options, zero-based correct indices, explanations and source slide references. The answer keys are readable in this public repository. |
| [drizzle/](drizzle/) | Ordered SQL migrations, constraints, the live room view and winner-selection trigger. |
| [scripts/](scripts/) and [.openai/hosting.json](.openai/hosting.json) | Build and validation tools and the Sites binding manifest. |
| [tests/](tests/) | Disposable SQLite server, functional, browser and load tests. |
| [vendor/qr/](vendor/qr/) and [licenses/](licenses/) | Bundled QR encoder and third-party notices, including the Inter font licence. |

The original question set was written from the Studio Session #2 workshop deck. Its slide references are kept with each question. The repository includes the project's MIT licence and the notices for bundled third-party materials. [Project licence](LICENSE) · [Third-party notices](licenses/)
