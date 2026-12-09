#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
STACK_NAME="${STACK_NAME:-SidequesterStack}"
REGION="${AWS_REGION:-eu-west-1}"

cd "$ROOT"
npm ci
npm run build

aws cloudformation deploy \
  --template-file infra/cloudformation.yaml \
  --stack-name "$STACK_NAME" \
  --region "$REGION" \
  --no-fail-on-empty-changeset

output() {
  aws cloudformation describe-stacks \
    --stack-name "$STACK_NAME" --region "$REGION" \
    --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue | [0]" \
    --output text
}

bucket="$(output BucketName)"
distribution="$(output DistributionId)"
url="$(output Url)"

aws s3 sync dist/assets/ "s3://$bucket/assets/" \
  --delete --cache-control 'public,max-age=31536000,immutable' --region "$REGION"
aws s3 cp dist/index.html "s3://$bucket/index.html" \
  --content-type 'text/html; charset=utf-8' --cache-control 'no-cache' --region "$REGION"
aws cloudfront create-invalidation --distribution-id "$distribution" \
  --paths '/*' --query 'Invalidation.Id' --output text

printf 'Deployed: %s\n' "$url"
