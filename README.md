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

Deployment is pending. Do not upload `dist/` directly to S3 or invalidate CloudFront as a deployment method. The shared `StaticSite-test` CloudFormation stack owns bucket `test-854656252703` and distribution `E2KCMPC4W0LXDC` in `us-east-1`. Its `Custom::CDKBucketDeployment` has `Prune: true`, so manually uploaded files may disappear on the next stack update.

Integrate this app into the source of that shared CFN/CDK stack, not a separate Sidequester stack:

1. Build with `npm ci && npm run build` (Vite's base is `/sidequester/`).
2. Include `dist/index.html` and `dist/assets/` under `sidequester/` in the shared stack's deployment asset, alongside its existing files. Preserve the existing root site.
3. Deploy the updated shared stack through its normal CloudFormation pipeline. The resulting URL is `https://dgnp2tle11eu3.cloudfront.net/sidequester/index.html`.

The shared stack source is not present in this repository, and this EC2 role cannot create CloudFormation changesets. Until the owning repository/pipeline is identified and updated, Sidequester is not live.
