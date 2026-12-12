# Studio Rush

Studio Rush is the live quiz used by the **OpenAI Student Collective at KIIT**. Students answer on their phones, presenters control the room, and a separate projector view shows the game to the audience. Use the seven workshop questions or import a room-specific Excel quiz. Every correct answer earns 10 leaderboard points. Fastest Finger gives the first server-accepted correct answer another 2 points, even if that player has already won a prize. The first eligible correct answer also wins the round prize.

[Play Studio Rush](https://studio-rush-game.vercel.app/) · [Join with a PIN](https://studio-rush-game.vercel.app/join) · [Open the presenter desk](https://studio-rush-game.vercel.app/presenter)

## Production storage

Studio Rush uses a dedicated Neon Postgres database in Singapore. Vercel supplies the pooled DATABASE_URL for production only. The production build installs the private game schema once and checks it on every release. A configured Neon failure stops deployment. The health endpoint should return storage set to neon. Create fresh rooms after switching providers. Legacy rooms and host sessions do not transfer automatically.

## Play as a student

1. **Join while the lobby is open.** Scan the projected QR code, follow the presenter's join link, or enter the six-digit game PIN on the home page. Students can play without an account.
2. **Pick a nickname and avatar.** Use a name unique to that room, up to 22 characters. Select **Join room**. The lobby shows your PIN and player count. You can change your avatar there before the game starts.
3. **Choose one answer per round.** The question appears during a reading period (10 seconds by default), then opens for answers (30 seconds by default). Tap one of the four answer tiles. Your first accepted answer uses your attempt. Everyone else can answer until the deadline, even after the prize has been claimed. The server timestamps each submission.
4. **Watch the reveal.** The presenter reveals the winner and recorded response time, then the correct answer and its explanation. If time runs out without a correct answer, the round has no winner.
5. **Reconnect in the same browser.** Keep your original game tab. If the connection drops, let it reconnect or reload that tab. The app restores your room session and checks the status of a pending submission. A different browser profile has a separate player identity.
6. **Follow the room leaderboard.** Every joined player starts at zero. The highest points total wins. Ties favour more correct answers, then the lowest total response time on correct answers, excluding pauses. Exact ties share a rank. Server acceptance order decides the single speed bonus even when two answers share a timestamp. The green dot indicates recent activity. Disconnected players keep their scores and voided attempts contribute no points.

## Run a room as a presenter

### Set up and admit players

1. Open the presenter desk in the browser you will use to run the quiz. Anyone can create a room.
2. For a new event, set **Reading time**, **Answer time**, and **Allow repeat winners** before selecting **Create room**. It is enabled by default. Clear it to limit each player to one prize. Previous winners can keep answering and earning leaderboard points.
3. To reopen one of your rooms, select its PIN under **Quiz rooms** in the same browser. Your host cookie expires with the room after seven days.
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
| The answer timer expires | **Reveal winner** | The first eligible correct player's nickname and response time, or a no-winner message. |
| You are ready to discuss the question | **Show explanation** | The correct choice and the teaching explanation. |
| The explanation is complete | **Continue**, then **Start next round** | A waiting screen before the next countdown. After the last question, use **End game and show results**. |
| An attempt needs to be cancelled | **Void round** and confirm | The attempt loses its prize and points. Re-run the same question with fresh attempts or skip it. |
| The event needs to finish early | **End room**, then confirm | The lobby or active game closes immediately. All screens show final standings, accepted answers still count, and presenters can export the rounds played. |

During play, **Game control** shows the question, time remaining, room PIN, connected players and answers received. The projector follows each transition automatically and has read-only access. Use the student join link or QR code when inviting players.

### View standings and export results

On **Final results**, all players see the room standings followed by the rounds played. Each winning row shows the winner’s nickname and server-recorded response time. The room creator can reopen these results from the desk.

Choose **Export CSV** to download `studio-rush-winners.csv`. It contains the room ID, round number, question ID, winner ID and display name, server acceptance time in UTC, response duration in milliseconds and the stored prize-distribution status for compatibility with existing records. **Rooms expire seven days after creation**, so save the CSV within that window.

## Deploy to Vercel

Pushes to `main` run the game tests and deploy to the `studio-rush-game` Vercel project. GitHub Actions authenticates with a project-scoped OIDC policy for the production workflow. The project uses Hono and Node.js 24.

For Supabase, install `supabase/studio.sql` once in a transaction on the dedicated project and provision a random server credential by storing only its SHA-256 digest in `studio_rush.credential`. Set the sensitive production variable `STUDIO_SUPABASE` to JSON with keys `origin`, `publishable`, and `secret`. Only server code reads them. Production verifies access before deployment. When this variable is present all room operations go to PostgreSQL, including cleanup and exports. No existing rooms are copied and there is no automatic failover between databases.

The GitHub verification job uses an ephemeral PostgreSQL cluster to test 400 isolated players before release. To run it locally with PostgreSQL and pg_virtualenv installed, run `npm run build` followed by `node --test tests/postgres.test.mjs`.

For legacy SQLite deployments only, configure `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` with writable access to the game's Turso database. The production build applies the versioned migrations. Visit `/healthz` to check the database and `/presenter` to create a room. The daily cron also runs the existing seven-day cleanup.

### Moving existing rooms

Run the copy between games, after presenters have finished recording results. A private JSON snapshot uses `version: 1` and a `tables` object with arrays for `rooms`, `room_questions`, `participants`, `rounds`, `submissions`, `receipts` and `void_history`. Include every column in those tables. Keep the snapshot private because it contains room access information.

In a checkout with the destination Turso credentials in the environment, supply the snapshot on standard input:

```bash
node scripts/import-rooms.mjs < /private/path/studio-rush-rooms.json
```

The importer checks every copied row before committing. Identical records can be imported again. A conflict rolls back the copy. Room IDs, PINs, scores, winner receipts, prize status and expiry times are preserved. The snapshot contains game records. New rooms issue a presenter cookie on creation. Participant cookies belong to the original domain, so finish active games there and start new games on Vercel.

## Build and rehearse locally

Use **Node.js 24**, npm and Bash. These commands install the pinned Excel reader, build the Worker and run a local game from the checkout.

```bash
npm ci
npm run build
npm run validate
node tests/run-local.mjs smoke
```

The build writes the Worker to `dist/server/index.js` and copies the SQL migrations into `dist/`. The smoke command starts a loopback server with temporary SQLite storage. It plays all seven rounds and checks submissions, timeouts, voids, prize tracking and CSV export.

For an interactive rehearsal, build once, then start the loopback adapter in a terminal.

```bash
STUDIO_RUSH_PORT=8787 node tests/sqlite-server.mjs
```

Open `http://127.0.0.1:8787/presenter` and create a room. Join from a separate browser profile to try the student view. Press **Ctrl+C** to stop it and remove its temporary database.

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

The Vercel function stores questions, submissions and results in the configured database.

| Path | Contents |
| --- | --- |
| [ui/](ui/) | Participant, presenter and projector views, styles, sound cues and browser session handling. |
| [worker/](worker/) | HTTP routes, role checks, room transitions, live updates, winner processing and CSV export. |
| [worker/questions.json](worker/questions.json) | Seven questions with topics, four ordered options, zero-based correct indices, explanations and source slide references. The answer keys are readable in this public repository. |
| [drizzle/](drizzle/) | Ordered SQL migrations, constraints, the live room view and winner-selection trigger. |
| [scripts/](scripts/) | Build, import and validation tools. |
| [tests/](tests/) | Disposable SQLite server, functional, browser and load tests. |
| [vendor/qr/](vendor/qr/) and [licenses/](licenses/) | Bundled QR encoder and third-party notices, including the Inter font licence. |

The original question set was written from the Studio Session #2 workshop deck. Its slide references are kept with each question. The repository includes the project's MIT licence and the notices for bundled third-party materials. [Project licence](LICENSE) · [Third-party notices](licenses/)

## Local venue backup

On Windows with Node 24, double-click **Start-Studio-Rush.cmd**. Choose the private network the phones are on. The presenter opens on the laptop. Keep the console open, create a new room, import the quiz and display its new QR code. Use the same laptop browser to resume. The database stays in venue.sqlite. Stop with Ctrl+C.

Use only on a trusted network that permits device-to-device connections. This backup uses unencrypted HTTP and accepts presenter controls from the laptop only. A guest network with client isolation will prevent joining. Test a phone on Wi-Fi with mobile data off before admitting the room. Internet links and rooms are separate. Do not expose this server to the internet.
