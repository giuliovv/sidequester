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

This app uses an isolated prefix on the existing `StaticSite-test` CloudFormation stack in account `854656252703`; it does not create a separate stack or modify the site at the distribution root. With AWS CLI credentials that can write the shared bucket prefix and invalidate CloudFront:

```bash
bash infra/deploy.sh
```

The script builds for `/sidequester/`, syncs only `s3://test-854656252703/sidequester/`, invalidates only that CloudFront path, and prints the HTTPS URL. The shared bucket is in `us-east-1`; CloudFront is global. There is no custom domain.

Live: https://dgnp2tle11eu3.cloudfront.net/sidequester/index.html
