#!/usr/bin/env bash
# The nightly test suites, run on the maintainer's PC instead of on GitHub Actions, so they use no
# Actions minutes (Brahm, 2026-12-03). It does what .github/workflows/data-mcp-tests.yml and
# skills-python-tests.yml did each night: run a suite only when its inputs changed since the last
# commit it tested, and file each failing test file or folder as an issue under the same titles,
# reusing an open one with a comment.
#
# run-nightly-tests.ps1 starts it with Git for Windows' bash, in its own clone at origin/main, with
# node, npm and the Python that has the suites' packages on PATH. Usage:
#
#   run-nightly-tests.sh --state <dir> [--suite data-mcp|skills-python]... [--force] [--dry-run]
#
# --state  holds <suite>.tested (the last commit each suite tested), <suite>.log (the last log) and
#          the last issue payload sent.
# --force  runs a suite even when its inputs are unchanged.
# --dry-run prints the issues it would file and files nothing.
#
# Filed issues carry test names and the computer's run date, never test output (the workflows'
# hygiene rule, #701). GitHub writes go through `gh api` with the body in a file.
# Exit: 0 when every suite that ran passed or was skipped, 1 when any failed.
set -uo pipefail

repo="Mharbulous/probanda-dev"
state="" force=0 dry=0 suites=()
while [ $# -gt 0 ]; do
  case "$1" in
    --state) state=$2; shift 2 ;;
    --suite) suites+=("$2"); shift 2 ;;
    --force) force=1; shift ;;
    --dry-run) dry=1; shift ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
  esac
done
[ -n "$state" ] || { echo "give --state <dir>" >&2; exit 2; }
[ ${#suites[@]} -gt 0 ] || suites=(data-mcp skills-python)
mkdir -p "$state"
root=$(git rev-parse --show-toplevel) || exit 2
cd "$root"
head=$(git rev-parse HEAD)
today=$(date -u +%Y-%m-%d)

inputs_of() {
  case "$1" in
    data-mcp) echo '^(source/skills/|source/lawyer/|source/researcher/|source/mcp-shared/|scripts/nightly-tests/)' ;;
    skills-python) echo '^(source/|scripts/|plugins/)' ;;
  esac
}

# Whether the suite's inputs changed since the commit it last tested. An unknown or unreachable
# base runs the suite.
needs_run() {
  local suite=$1 base
  [ "$force" = 1 ] && { echo "$suite: forced"; return 0; }
  base=$(cat "$state/$suite.tested" 2>/dev/null || true)
  [ -n "$base" ] || { echo "$suite: no commit tested yet"; return 0; }
  [ "$base" != "$head" ] || { echo "$suite: main is unchanged since $base was tested"; return 1; }
  git cat-file -e "$base^{commit}" 2>/dev/null || { echo "$suite: $base is not in this clone"; return 0; }
  if git diff --name-only "$base" "$head" | grep -qE "$(inputs_of "$suite")"; then
    echo "$suite: inputs changed since $base"; return 0
  fi
  echo "$suite: no input changed since $base"; return 1
}

run_data_mcp() {
  local log=$1
  (
    cd source/lawyer/mcp || exit 1
    npm ci --ignore-scripts && npm run build && node scripts/bundle.mjs &&
      COCLERK_TEST_NO_BUDGETS=1 node scripts/test.mjs
  ) 2>&1 | tee "$log"
}

run_skills_python() {
  local log=$1 status=0 count=0 dir code
  : > "$log"
  while IFS= read -r dir; do
    count=$((count + 1))
    echo "--- $dir ---" | tee -a "$log"
    code=0
    python -m pytest "$dir" -q 2>&1 | tee -a "$log" || code=$?
    if [ "$code" -ne 0 ]; then
      echo "--- $dir failed (exit $code) ---" | tee -a "$log"
      status=1
    fi
  done < <(find source/skills source/*/tests scripts/tests -name 'test_*.py' | sed 's#/[^/]*$##' | sort -u)
  [ "$count" -gt 0 ] || { echo "no test folders found" | tee -a "$log"; return 1; }
  return $status
}

# The failing tests of one failing file (data-mcp) or folder (skills-python), one "- name" a line.
# skills-python ids come from pytest's FAILED summary lines, with the message after the id dropped,
# and from its SUBFAILED lines, which name the subtest before the id: "SUBFAILED[msg] (k=v) <id>",
# either part optional, or "SUBFAILED(<subtest>) <id>" when both are absent. Both the message and
# the parameters can hold spaces, so that id is found by its folder path.
failing_tests() {
  local suite=$1 log=$2 unit=$3
  if [ "$suite" = data-mcp ]; then
    awk -v f="$unit" '
      { sub(/\r$/, "") }
      /^--- .* failed \(exit / { on = index($0, "--- " f " failed") == 1; next }
      on && /^not ok [0-9]+ - / { sub(/^not ok [0-9]+ - /, "- "); print }' "$log"
  else
    awk -v d="$unit" '
      function nodeid(rest,  id, e) {
        id = rest; sub(/ .*/, "", id)
        if (index(id, "[") && !index(id, "]")) { e = index(rest, "] - "); id = e ? substr(rest, 1, e) : rest }
        return id }
      { sub(/\r$/, "") }
      /^--- .* ---$/ { on = ($0 == "--- " d " ---"); next }
      on && /^FAILED / { print "- " nodeid(substr($0, 8)) }
      on && /^SUBFAILED/ && (k = index($0, " " d "/")) {
        print "- " nodeid(substr($0, k + 1)) " " substr($0, 10, k - 10) }' "$log"
  fi
}

# One issue per failing unit, reused while it stays open.
file_failures() {
  local suite=$1 log=$2 label units unit title tests body number payload
  case "$suite" in
    data-mcp) label="Daily data-mcp test failing" ;;
    skills-python) label="Daily skills-python test failing" ;;
  esac
  units=$(sed -n 's/^--- \(.*\) failed (exit .*) ---\r\?$/\1/p' "$log" 2>/dev/null)
  [ -n "$units" ] || units="(no test file: the run failed outside the suite)"
  payload="$state/issue-payload.json"
  while IFS= read -r unit; do
    title="$label: $unit"
    tests=$(failing_tests "$suite" "$log" "$unit")
    body=$(printf 'Failed in the nightly run on %s, at commit %s, on the maintainer'"'"'s PC (scripts/nightly-tests).\n\nFailing tests:\n%s\n' \
      "$today" "${head:0:12}" "${tests:-- (none named; see the log on that PC)}")
    if [ "$dry" = 1 ]; then
      printf '[dry-run] would file "%s":\n%s\n' "$title" "$body"
      continue
    fi
    number=$(gh api -X GET search/issues -f q="repo:$repo is:issue is:open in:title \"$title\"" \
      --jq ".items[] | select(.title == $(jq_string "$title")) | .number" | head -n 1)
    if [ -n "$number" ]; then
      python -c 'import json,sys; print(json.dumps({"body": sys.argv[1]}))' "$body" > "$payload"
      gh api -X POST "repos/$repo/issues/$number/comments" --input "$payload" --jq '.html_url'
    else
      python -c 'import json,sys; print(json.dumps({"title": sys.argv[1], "body": sys.argv[2]}))' "$title" "$body" > "$payload"
      gh api -X POST "repos/$repo/issues" --input "$payload" --jq '.html_url'
    fi
  done <<< "$units"
}

jq_string() { python -c 'import json,sys; print(json.dumps(sys.argv[1]))' "$1"; }

overall=0
for suite in "${suites[@]}"; do
  case "$suite" in data-mcp|skills-python) ;; *) echo "unknown suite $suite" >&2; exit 2 ;; esac
  needs_run "$suite" || continue
  log="$state/$suite.log"
  if "run_${suite//-/_}" "$log"; then
    echo "$suite: passed at $head"
    echo "$head" > "$state/$suite.tested"
  else
    echo "$suite: failed at $head"
    echo "$head" > "$state/$suite.tested"
    overall=1
    file_failures "$suite" "$log"
  fi
done
exit $overall
