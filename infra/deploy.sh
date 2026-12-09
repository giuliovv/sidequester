#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REGION="${AWS_REGION:-us-east-1}"
BUCKET="${SHARED_BUCKET:-test-854656252703}"
DISTRIBUTION_ID="${SHARED_DISTRIBUTION_ID:-E2KCMPC4W0LXDC}"
DOMAIN="${SHARED_DOMAIN:-dgnp2tle11eu3.cloudfront.net}"

cd "$ROOT"
npm ci
npm run build

aws s3 sync dist/assets/ "s3://$BUCKET/sidequester/assets/" \
  --delete --cache-control 'public,max-age=31536000,immutable' --region "$REGION"
aws s3 cp dist/index.html "s3://$BUCKET/sidequester/index.html" \
  --content-type 'text/html; charset=utf-8' --cache-control 'no-cache' --region "$REGION"
aws cloudfront create-invalidation --distribution-id "$DISTRIBUTION_ID" \
  --paths '/sidequester/*' --query 'Invalidation.Id' --output text

printf 'Deployed: https://%s/sidequester/index.html\n' "$DOMAIN"
