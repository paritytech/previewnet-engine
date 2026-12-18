#!/usr/bin/env bash
# Fails when a stable release newer than $1 exists. Re-running an older release's failed jobs
# reuses its prepare outputs, so each publishing job checks this itself: an older version must
# not move npm's, Docker's or GitHub's `latest` back.
set -euo pipefail
tag=$1
release_tags=$(gh release list --exclude-drafts --exclude-pre-releases --limit 1000 --json tagName --jq '.[].tagName')
newest=$(printf '%s\n' "$release_tags" "$tag" | sort -V | tail -n 1)
if [ "$newest" != "$tag" ]; then
  echo "::error::$newest is already released, so $tag, an older version, isn't published"
  exit 1
fi
