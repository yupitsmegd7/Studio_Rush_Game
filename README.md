# Studio Rush

Studio Rush is the live quiz used by the **OpenAI Student Collective at KIIT**. Students answer on their phones, presenters control the room, and a separate projector view shows the game to the audience. Use the seven workshop questions or import a room-specific Excel quiz. Every correct answer earns a leaderboard point. The first eligible correct answer also wins the round prize.

[Play Studio Rush](https://studio-rush-kiit.gouravduttagd7.chatgpt.site/) · [Join with a PIN](https://studio-rush-kiit.gouravduttagd7.chatgpt.site/join) · [Open the presenter desk](https://studio-rush-kiit.gouravduttagd7.chatgpt.site/presenter)

## Play as a student

1. **Join while the lobby is open.** Scan the projected QR code, follow the presenter's join link, or enter the six-digit game PIN on the home page. Students can play without a ChatGPT account.
2. **Pick a nickname and avatar.** Use a name unique to that room, up to 22 characters. Select **Join room**. The lobby shows your PIN and player count. You can change your avatar there before the game starts.
3. **Choose one answer per round.** After a 0.5-second countdown, the question opens for 30 seconds. Tap one of the four answer tiles. Your first accepted answer uses your attempt. Everyone else can answer until the deadline, even after the prize has been claimed. The server timestamps each submission.
4. **Watch the reveal.** The presenter reveals the winner and recorded response time, then the correct answer and its explanation. If time runs out without a correct answer, the round has no winner.
5. **Reconnect in the same browser.** Keep your original game tab. If the connection drops, let it reconnect or reload that tab. The app restores your room session and checks the status of a pending submission. A different browser profile has a separate player identity.
6. **Follow the room leaderboard.** Every joined player starts at zero. More correct answers rank higher. For equal scores, the server uses the time each player reached that total. Players who reach the same total in the same millisecond share a rank. The green dot indicates recent activity. Disconnected players keep their scores and voided attempts contribute no points.

## Run a room as a presenter

### Set up and admit players

1. Open the presenter desk and choose **Sign in with ChatGPT**. Gourav Dutta and Ashmit Avash each use their own approved, verified account. If the desk offers **Switch account**, choose the account associated with your organiser email.
2. For a new event, set **Allow repeat winners** before selecting **Create room**. It is enabled by default. Clear it to limit each player to one prize. Previous winners can keep answering and earning leaderboard points.
3. To take over an existing session, select its PIN under **Quiz rooms**. Either authorised presenter can reopen any unexpired room, run rounds and manage results.
4. Share the PIN or use **Copy join URL**. **Open projector** opens the audience display in a separate tab. Move that tab to the shared screen and select **Enable audio** there for countdown and winner sounds. **Mute audio** turns them off on that device.
5. Check the lobby roster before starting. Use the **×** next to a nickname and confirm to remove that participant. The room tracks total players and recently connected players separately. New players can join until the first round starts.

### Import questions from Excel

Download the [Excel template](ui/studio-rush-template.xlsx) or select **Download Excel template** in the presenter desk. Replace its example row with your questions. Each row becomes one round, in workbook order.

| Column | What to enter |
| --- | --- |
| Question | The question shown to players. |
| Option A, Option B, Option C, Option D | Four distinct, nonempty choices in separate columns. |
| Correct Answer | A, B, C or D. The numbers 1 through 4 also work. |
| Topic, Explanation | Optional. The topic labels the results and the explanation appears when the presenter reveals the answer. |

Save as `.xlsx`, then select the file under **Import Excel questions**. Use 1–100 questions and a workbook up to 2 MB. The importer reads the sheet named **Questions**, or the first sheet if that name is absent. It ignores blank rows and shows the question count and first prompt for review. Correct any reported row errors before importing.

Select **Create room** to use the workbook for a new room. In an existing lobby, choose the file and select **Replace room questions** before starting round one. A rejected workbook leaves the saved questions intact. Each room has its own question set.

### Control the rounds

| Situation | Presenter control | What the room sees |
| --- | --- | --- |
| Everyone is ready | **Start round 1** or **Start next round** | The countdown, then the question and four choices. |
| You need to interrupt a countdown or open question | **Pause round**, then **Resume round** | The clock freezes and resumes with the remaining time. Recorded answers stay in place. |
| The 30 seconds expire | **Reveal winner** | The first eligible correct player's nickname and response time, or a no-winner message. |
| You are ready to discuss the question | **Show explanation** | The correct choice and the teaching explanation. |
| The explanation is complete | **Continue**, then **Start next round** | A waiting screen before the next countdown. After the last question, use **End game and show results**. |
| An attempt needs to be cancelled | **Void round** and confirm | The attempt loses its prize and points. Re-run the same question with fresh attempts or skip it. |
| The event needs to finish early | **End room**, then confirm | The lobby or active game closes immediately. All screens show final standings, accepted answers still count, and presenters can export the rounds played. |

During play, **Game control** shows the question, time remaining, room PIN, connected players and answers received. The projector follows each transition automatically and has read-only access. Use the student join link or QR code when inviting players.

### View standings and export results

On **Final results**, all players see the room standings followed by the rounds played. Each winning row shows the winner’s nickname and server-recorded response time. Either presenter can reopen these results from the desk.

Choose **Export CSV** to download `studio-rush-winners.csv`. It contains the room ID, round number, question ID, winner ID and display name, server acceptance time in UTC, response duration in milliseconds and the stored prize-distribution status for compatibility with existing records. **Rooms expire seven days after creation**, so save the CSV within that window.

## Deploy on Vercel with the existing rooms

Vercel serves the student and projector pages. Its room API forwards player actions and live updates to the existing Studio Rush backend. A PIN created by either presenter works on both domains, and answers from both sites count toward the same winner and leaderboard. Opening `/presenter` on Vercel takes organisers to the existing verified-account sign-in and dashboard.

| Vercel setting | Value |
| --- | --- |
| Repository and production branch | `yupitsmegd7/Studio_Rush_Game`, `main` |
| Root directory and preset | Repository root (`./`), Other |
| Node.js | `24.x` |
| Install command | `npm install` or `npm ci` |
| Build command | `npm run build:vercel` |
| Output directory | `public` |

The checked-in `vercel.json` supplies the build command, public directory and routes. The shared deployment uses the existing Sites database and presenter authentication. It requires no extra environment variables. A production push to the connected branch triggers a new Git deployment. To test the build and a cross-site quiz locally, run `npm ci`, `npm run build:vercel` and `npm run test:vercel`.

Share the Vercel site's `/join` link and the presenter's six-digit PIN. The desk’s existing links and QR codes also work. A player's session cookie belongs to the domain where they joined, so they should keep using that domain and browser throughout a game. To recover the same nickname after a disconnect, reopen the original game tab.

## Build and rehearse locally

Use **Node.js 24**, npm and Bash. These commands install the pinned Excel reader, build the Worker and run a local game from the checkout.

```bash
npm ci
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
| Saved-room upgrade, custom banks, ranking and room closure | `node tests/room-features.mjs` |
| Simultaneous submissions with 2 to 250 local players | `node tests/run-local.mjs load` |

The browser suites use Playwright and its Chromium browser. Install them locally with `npm install --no-save --package-lock=false playwright` and `npx playwright install chromium`. Run `node tests/quiz-import-browser.mjs` for an Excel upload, live leaderboard and early finish across five browser sessions. Run `node tests/admin-browser.mjs` for a complete two-presenter game. The test guide covers the multi-device game, optional QR decoder, network workloads and database checks. [Test guide](tests/README.md)

## How the game works

The browser receives room updates through server-sent events and resynchronises after a disconnect. The server checks the room, round attempt, session and time window before accepting a submission. A database constraint allows one recorded answer per player per round. A trigger records the receipt and awards the first eligible correct submission the round prize in one transaction. The leaderboard counts accepted correct submissions for each player. Retrying the same request returns its existing receipt.

The hosted Worker uses the D1 binding `DB`. For presenter actions it checks the authenticated identity and verified email supplied by Sites against the private `PRESENTER_EMAILS` setting. Questions, submissions and results live in the room database. Releases to the live URL are managed in Sites.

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
