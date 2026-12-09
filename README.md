# Sidequest City

A small, mobile-first map for turning errands into missions. Guest missions live on one device. Sign in with Google to sync missions across devices, share an assignment link, and see completion updates from the other player in real time.

## Run

```bash
npm install
npm run dev
```

Open the URL Vite prints (usually `http://localhost:5173`). `npm run build` creates a static `dist/` folder suitable for static hosting.

## How it works

- Click **New mission**, write an errand, then tap the map to place its marker. You can also use your location to move the map to your area.
- Guests can create missions without an account. They remain in `localStorage`; legacy links embed the mission and import a separate copy on the recipient's device.
- Signed-in users store missions in Firestore. Share a mission to send a claimable link. The first signed-in recipient to open it becomes the assignee; both users can mark it complete. The owner can delete it, and the assignee can leave it.
- Existing guest missions are **not** uploaded automatically on sign-in. Use **Move local missions to my account** to import them explicitly. The local copy is removed only after Firestore confirms the batch.
- Firestore rules in `firestore.rules` restrict list and writes to the owner or assignee. An unclaimed mission can be fetched by any signed-in user who knows its random link ID, but cannot be listed. Treat links as invitations, not as private messages.
- Map tiles come from OpenStreetMap. Do not put sensitive information in mission text or share links. For a public launch, use a production tile provider and add abuse/cost controls for mission creation.

## Firebase setup

Firebase project: `sidequester-e6740`. The web config in `src/firebase.ts` is public; no Admin SDK key is shipped to the browser. To activate cloud sync:

1. Enable **Authentication → Sign-in method → Google** and add `sidequester.aws.giuliovaccari.it` to **Authentication → Settings → Authorized domains**.
2. Create a **Cloud Firestore Standard** database in **Native mode**, preferably in an EU location. Use restrictive initial rules; location cannot be changed later.
3. Deploy `firestore.rules` before inviting users: `firebase deploy --only firestore:rules --project sidequester-e6740` (the repo includes `firebase.json`). Verify the published rules in the Firebase console.
4. The AWS-hosted deployment uses only the public web SDK. Administrative operations from this EC2 use keyless AWS-to-Google federation via `GOOGLE_APPLICATION_CREDENTIALS=/home/ubuntu/.config/sidequester/aws-wif.json`; never commit a service-account private key.

The look is an original neon coastal-game aesthetic. It does not use GTA assets or branding.

## Pairing rollout (PR 1)

The pairing foundation adds `users`, `invites`, and `pairs` documents. The existing mission-claim links remain available until the paired mission UI ships. A signed-in person can create a 48-hour, one-use invite; the recipient joins with Google sign-in. Cloud Functions perform the atomic acceptance transaction, and Firestore rules deny browser edits to pair membership. The next PR replaces per-mission sharing with direct paired assignments.

Before testing a merged pairing build, deploy the callable functions and rules to the same Firebase project:

```bash
cd functions && npm ci && cd ..
npx firebase-tools deploy --only functions,firestore:rules --project sidequester-e6740
```

This requires Firebase Functions billing to be enabled. Rules can be checked without publishing them using `GOOGLE_APPLICATION_CREDENTIALS=/home/ubuntu/.config/sidequester/aws-wif.json python3 tests/rules_test.py` from this EC2 (or equivalent Google ADC with Firebase Rules permissions).

## Deploy

The `Sidequester` CDK stack owns its private S3 bucket, CloudFront distribution, and Route 53 records. It uses the existing `aws.giuliovaccari.it` delegated zone and wildcard certificate. Deploy only through CloudFormation/CDK, never by uploading files manually:

```bash
npm ci && npm run build
cd infra && npm ci && npm run deploy
```

The URL is `https://sidequester.aws.giuliovaccari.it`. To remove all resources, run `npm run destroy` from `infra/` and review the CDK confirmation. The shared `StaticSite-test` stack is not touched.
