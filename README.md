# Sidequester

A mobile-first app for sending small real-life missions to your person. Pair once, send directly, and see progress live. No score, streaks, points, or opening-hours data.

## Guest recipients

1. The sender signs in with Google and creates a one-use invite (48-hour expiry).
2. Opening it automatically creates a Firebase anonymous session and joins the pair using the sender's chosen name. No login screen or Google account is needed.
3. Guests can read, start, complete, decline, reply to, and receive live updates about their missions. Access persists in that browser.
4. Sending missions or inviting someone requires connecting Google. This is enforced by Firestore rules and the API, as well as the UI.
5. Connecting a new Google account links it to the same UID. If the Google account already exists and is unpaired, the API verifies both identities and transfers the pair and mission history in one transaction. An already-paired target is rejected without changing guest access. Existing-account transfers currently cap history at 450 mission/invite documents to keep the transaction bounded.

Accepted invites cannot be reused by another browser. A retry by the same recipient is safe. Pending invites can be revoked; leaving a pairing ends it for both people. Guests should connect Google before clearing browser data, signing out, or moving to another device.

## Run

```bash
npm ci
npm run dev
```

The Vite frontend uses Firebase Auth and Firestore (`sidequester-e6740`). Firebase Google and anonymous providers must be enabled; the live/local hostnames must be authorized for Google sign-in. Browser config is public; no Admin credentials are shipped.

Pairing, invites, account upgrades, and push run in **one AWS Lambda**, `sidequester-api`, behind CloudFront `/api/*`. There are no Firebase Cloud Functions; Firebase stays on Spark. Lambda accesses Google with AWS workload identity federation (`backend/wif.json`), without a private key. POST endpoints use Firebase Bearer tokens: `createInvite`, `previewInvite` (public), `acceptInvite`, `revokeInvite`, `upgradeGuest`, `renameSelf`, `endPair`, `notify`.

`users`, `pairs`, `invites`, and `missions` hold the state; only pair members can read their missions. Membership changes go through the API. Queries include the active pair ID. Real-time listeners update both screens; Firestore persistence and a local outbox handle offline sends. Stable mission IDs prevent duplicate documents on retry. Legacy claim-link rules remain temporarily.

Sync errors identify access, session, offline, or quota problems. Reconnect refreshes the session, restarts Firestore networking, and recreates stopped listeners; returning online or reopening the tab also retries failed listeners. Old account/pair callbacks are ignored, and each listener clears only its own error. `/api/reportSyncError` records authenticated, deduplicated client diagnostics in the existing Lambda logs (UID, listener, error code, client version; no mission text or tokens).

Maps use Leaflet/OpenStreetMap, default to London, and offer optional browser location. Walking time is a straight-line estimate; Open in Maps opens real directions. No Rockstar assets are used.

## Notifications

The browser calls `/api/notify` after a mission write. The Lambda reads the stored mission, checks the caller and sends at most once per mission/status using `notifications/` markers. In-app listeners work independently of push. For optional web push, set the public `VITE_FIREBASE_VAPID_KEY` from Firebase Console > Cloud Messaging > Web Push certificates, then rebuild. Users opt in from Settings.

## Checks

```bash
npm run build
node --check backend/index.mjs
GOOGLE_APPLICATION_CREDENTIALS=/path/to/aws-wif.json python3 tests/rules_test.py
node backend/e2e/guest-upgrade.mjs
node backend/e2e/e2e.mjs
```

The rules suite uses Google's non-publishing test API. The upgrade test mocks verified Auth identities and exercises real Firestore transactions. `e2e.mjs` targets the deployed API. Tests create temporary data and clean it up.

For browser tests, start `node backend/e2e/ui-server.mjs` (local Vite/API against real Firebase), then run `node backend/e2e/guest-ui.mjs` and `node backend/e2e/pairing-ui.mjs`. These require Python Playwright/Chromium; `CHROMIUM_PATH` can override the EC2 browser path. Guest tests exercise real anonymous authentication and security rules.

`TEST_SYNC_RECOVERY=1 node backend/e2e/pairing-ui.mjs` deliberately sends the recipient's queries to an inaccessible pair, verifies the access warning, and checks that Reconnect restores live send/start/complete updates. Browser tests stub diagnostic reporting as well as push.

## Deploy

Enable anonymous Auth and publish the checked rules using Google ADC (on this EC2 the WIF file is `/home/ubuntu/.config/sidequester/aws-wif.json`):

```bash
GOOGLE_APPLICATION_CREDENTIALS=/path/to/aws-wif.json python3 infra/scripts/configure-firebase.py
npm run build
cd infra && npm ci && npm run deploy
```

The `Sidequester` CDK/CloudFormation stack owns Lambda/API Gateway (10 requests/sec), S3, CloudFront, and DNS at **https://sidequester.aws.giuliovaccari.it**. Deploy through CDK. The Google WIF provider `aws-giuliopt/sidequester-ec2` and service-account bindings must admit the Lambda role. No Cloud Functions or paid Firebase plan is required.
