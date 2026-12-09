# Sidequester

A two-person missions app. Pair once, then send everyday missions directly to each other. No accounts beyond Google sign-in, no score, streaks, or points. A mission needs only a title; place and note are optional.

## Local development

```bash
npm ci
npm run dev
```

Firebase project: `sidequester-e6740`. The web config in `src/firebase.ts` is public; Auth, Firestore rules, and callable functions enforce access. Google sign-in must be enabled, and the local or deployed hostname must be in Firebase Auth's authorized domains.

## Flow and data

- `users/{uid}` stores display name, photo URL, one `pairId`, and optional FCM tokens.
- `invites/{code}` is a 48-hour single-use invite. `createInvite`, `previewInvite`, and `acceptInvite` are callable Cloud Functions. Acceptance uses a Firestore transaction so one user cannot join two pairs.
- `pairs/{id}` has exactly two members. The browser cannot change membership. `endPair` ends the pair for both people; `renameSelf` updates both the profile and pair display name.
- `missions/{id}` belongs to a pair. The sender creates and may edit/cancel only while `sent`; only the recipient can start, finish, decline, or reply to a completed mission. Real-time listeners update both sides. Firestore persistence and a local outbox cover offline sends. The outbox uses stable document IDs so a retry cannot create a duplicate mission.
- Legacy claim-link rules remain temporarily for previously shared links; the new UI does not create them.
- A paired mission with a place shows an OpenStreetMap/Leaflet map and an Open in Maps link. Walking time is a straight-line estimate from optional browser geolocation, not a routed ETA. No opening-hours data is shown.

## Notifications

Cloud Functions send FCM on mission creation and on started, done, or declined transitions. In Settings, Enable notifications asks for browser permission and registers a Web Push token. Set `VITE_FIREBASE_VAPID_KEY` from Firebase Console > Project Settings > Cloud Messaging > Web Push certificates (see `.env.example`). This public key can be set at build time. Push is optional; real-time listeners still show every change without it. The service worker is `public/firebase-messaging-sw.js`.

## Checks and deploy

```bash
npm run build
node --check functions/index.js
GOOGLE_APPLICATION_CREDENTIALS=/path/to/aws-wif.json python3 tests/rules_test.py
```

The rules test uses Firebase's non-publishing Rules Test API. To deploy backend first (requires Firebase Functions billing and Google deploy IAM):

```bash
cd functions && npm ci && cd ..
GOOGLE_APPLICATION_CREDENTIALS=/path/to/aws-wif.json npx firebase-tools deploy --only functions,firestore:rules --project sidequester-e6740
```

After backend succeeds, deploy the static frontend through the `Sidequester` CDK/CloudFormation stack, not manual S3 upload:

```bash
npm ci && npm run build
cd infra && npm ci && npm run deploy
```

Live URL: `https://sidequester.aws.giuliovaccari.it`. The CDK stack owns its S3 bucket, CloudFront distribution, and Route 53 records in the existing delegated `aws.giuliovaccari.it` zone. The design is original and uses no Rockstar assets.
