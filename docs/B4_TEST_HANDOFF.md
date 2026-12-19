# B4 interview pilot handoff

Test the interview flow on your machine using the integrated `Development` branch. PR #5 merged B4 after a signed-in Startup interview completed and its report was generated successfully on retry. The main handoff is to verify question relevance, adaptive voice, Cognee findings in the next interview, and the remaining B4 release checks.

## 1. Check out the test branch

From your fork's checkout in PowerShell, fetch the integrated Development branch and switch to a local test branch.

```powershell
git fetch https://github.com/samarth-chawla/cognee-project.git Development
git switch -c b4-test FETCH_HEAD
git rev-parse --short HEAD
```

If you already have a local `b4-test` branch, fetch as above, then run `git switch b4-test` and `git merge --ff-only FETCH_HEAD`. Record the commit you test so we can reproduce your results.

## 2. Prepare your local database

1. Point `DATABASE_URL` in `.env.local` to your own PostgreSQL test database. Configure your development Clerk, Gemini, Deepgram, and Cognee settings in the same file.
2. Run `npm.cmd ci` to install the locked dependencies, then check the database:

   ```powershell
   npm.cmd exec -- prisma migrate status
   ```

3. Confirm Prisma shows a local database host such as `localhost` or `127.0.0.1`. If the schema is up to date, continue. If it lists pending migrations, run `npm.cmd run db:migrate` on that local database. If a restored database has divergent migration history, use a fresh local test database.

B4 adds no migration files. All database setup and testing in this handoff uses local PostgreSQL. Keep `.env.local` and its credentials private.

## 3. Enable and start the pilot

The pilot is the comprehensive interview flow enabled for this test run. Add these settings to `.env.local`:

```dotenv
ENABLE_COMPREHENSIVE_INTERVIEW_SETUP=true
ENABLE_HYBRID_VOICE_PILOT=true
ENABLE_VOICE_SESSION_CLOCK=true
COMPREHENSIVE_INTERVIEW_QUESTION_BUDGET=4
```

The first flag shows **Comprehensive** as a setup option. The next two enable adaptive voice and the server-managed 15-minute timer. The budget allows four assessed questions, including the opening. An optional unscored conversation can follow if coverage and time allow.

Start the app and open [interview setup](http://localhost:3004/interviews/new).

```powershell
npm.cmd run dev -- --hostname localhost --port 3004
```

Use `localhost` for the app URL. The numeric loopback hostname caused a Clerk redirect loop during local testing. Restart the app after changing the flags.

## 4. Run the signed-in interview checks

1. Sign in with a test account. Complete onboarding and upload a test PDF résumé if prompted.
2. Choose **Comprehensive**, select **Startup** and **Frontend Development Intern**, and pass the mic check. Confirm the timer starts when the voice session is ready. With the four-question pilot budget, verify that the opening tests rendering, another question tests accessibility, and ownership questions concern frontend engineering decisions. Repeat with Mid-scale or MNC and another technical role.
3. Give a clear answer and check whether the follow-up relates to it. Use **Skip** on another question and check that the next question is usable. Test interruption and reconnect, and confirm reconnect preserves the current question and timer.
4. Finish the interview or select **End interview** and then **End and get report**. Confirm the report opens, refers to the questions that were actually asked, and leaves skipped or unasked topics unscored.
5. Start another comprehensive interview for the same role. Check whether preparation recalls a specific assessed finding from the first interview, where the first report had evidence to save.
6. Run a **Classic** interview through report delivery. In a separate comprehensive run, let the timer reach zero and confirm the microphone and playback stop and the session closes.

## 5. Share the results

Record the commit, scenario, and pass or fail. For failures, include the steps, expected result, and actual result. Record any measured response delay, early cutoffs, fallback use, transcript and report alignment, and available billing data. Note which checks used real providers and which used mocks.

Send the results to Samarth, review any failures together, and use follow-up PRs into `Development` for corrections. See the [full B4 checklist](OWNER_B_IMPLEMENTATION_PLAN.md#b4-verify-integration-and-release-readiness) for report retries, rollback, and release checks. Keep production enrollment gated until both owners have reviewed the live results.
