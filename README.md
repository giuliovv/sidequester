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

The infrastructure is in `infra/cloudformation.yaml`: a private S3 bucket with CloudFront Origin Access Control. With AWS CLI credentials for account `854656252703`:

```bash
bash infra/deploy.sh
```

The script builds, deploys/updates `SidequesterStack` in `eu-west-1`, uploads the static files, invalidates CloudFront, and prints the HTTPS URL. CloudFront itself is global. A custom domain is not configured.
