# Sidequest City

A small, mobile-first map for turning errands into missions. One person creates a mission and shares its link; the recipient opens it and marks it complete. No account or server required.

## Run

```bash
npm install
npm run dev
```

Open the URL Vite prints (usually `http://localhost:5173`). `npm run build` creates a static `dist/` folder suitable for static hosting.

## How it works

- Click **New mission**, write an errand, then tap the map to place its marker. You can also use your location to move the map to your area.
- Click **Share mission** to copy a link containing that single mission's details. No server stores or syncs missions.
- Created and received missions, plus their completion status, are saved in this browser's `localStorage`.
- Map tiles and address search are third-party services (OpenStreetMap and Nominatim). Do not put private information in mission text or share links. For a public launch, use a production tile/geocoding provider and a real backend for synchronized state.

The look is an original neon coastal-game aesthetic. It does not use GTA assets or branding.

## Deploy

The `Sidequester` CDK stack owns its private S3 bucket, CloudFront distribution, and Route 53 records. It uses the existing `aws.giuliovaccari.it` delegated zone and wildcard certificate. Deploy only through CloudFormation/CDK, never by uploading files manually:

```bash
npm ci && npm run build
cd infra && npm ci && npm run deploy
```

The URL is `https://sidequester.aws.giuliovaccari.it`. To remove all resources, run `npm run destroy` from `infra/` and review the CDK confirmation. The shared `StaticSite-test` stack is not touched.
