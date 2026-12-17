#!/usr/bin/env bash
# The tag still validates its version, builds its own artifacts and signs them independently.
set -euo pipefail
api="repos/$GITHUB_REPOSITORY/actions"
fallback() {
  echo "Running full validation in this release: $1"
  exit 0
}

# A retry should run the checks again instead of waiting for the same failed attempt.
[[ "$GITHUB_RUN_ATTEMPT" == 1 ]] || fallback "release retry"
runs=$(gh api "$api/workflows/ci.yml/runs?event=push&branch=OutcomeGo&head_sha=$GITHUB_SHA&per_page=10") ||
  fallback "CI lookup unavailable"
id=$(jq -er --arg sha "$GITHUB_SHA" --arg repo "$GITHUB_REPOSITORY" '
  first(.workflow_runs[] | select(.event == "push" and .head_branch == "OutcomeGo" and
    .head_sha == $sha and .head_repository.full_name == $repo and
    .path == ".github/workflows/ci.yml" and .run_attempt == 1 and
    ((.status == "queued" or .status == "in_progress" or .status == "waiting" or .status == "requested" or .status == "pending")
      or .conclusion == "success"))) | .id | numbers
' <<< "$runs") || {
  summary=$(jq -c '[.workflow_runs[] | {id, event, head_branch, head_sha, status, conclusion, run_attempt, path}]' <<< "$runs" 2>/dev/null || echo "unparseable")
  fallback "no matching product branch push (candidates=$summary)"
}

url="$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/actions/runs/$id"
echo "Checking $url"
# Read only the matching attempt. Never reuse a PR merge, a partial rerun or skipped checks.
required='["static","tests (server)","tests (worker)","tests (clients)","tests (remaining)","checks","database-fresh-schema"]'
for ((i=0; i<60; i++)); do
  run_status=$(gh api "$api/runs/$id/attempts/1" | jq -r '.status') || fallback "run status unavailable"
  jobs=$(gh api "$api/runs/$id/attempts/1/jobs?per_page=100") || fallback "job lookup unavailable"
  state=$(jq -er --argjson required "$required" --arg sha "$GITHUB_SHA" --arg run_status "$run_status" '
    [.jobs[] | select(.head_sha == $sha and (.name as $n | $required | index($n)))] |
    if any(.conclusion == "failure" or .conclusion == "timed_out") then "failed"
    elif any(.conclusion == "skipped" or .conclusion == "cancelled") then "fallback"
    elif (map(.name) | sort) == ($required | sort) and all(.conclusion == "success") then "success"
    elif $run_status != "completed" or any(.conclusion == null) then "waiting"
    else "fallback" end
  ' <<< "$jobs") || fallback "invalid job response"
  case "$state" in
    success)
      echo "Reused [validated OutcomeGo push]($url) for $GITHUB_SHA" >> "$GITHUB_STEP_SUMMARY"
      echo "reused=true" >> "$GITHUB_OUTPUT"
      exit 0 ;;
    failed)
      echo "::error::Required validation failed in $url"
      exit 1 ;;
    fallback) fallback "incomplete job set (run_status=$run_status)" ;;
  esac
  sleep 15
done
fallback "validation wait limit reached"
