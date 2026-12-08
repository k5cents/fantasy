#!/bin/sh
# gaa-pull: keeps ~/services/gaa/site at the tip of the `site` branch, which
# CI force-pushes after every master push that passes `make check`
# (.github/workflows/check.yml). Pull, not push, so nothing outside the house
# holds a way in to k5aux (decided 2026-12-08; the workflow has the why).
#
# The repo is public, so this needs no credentials. `git ls-remote` is one
# cheap round trip, so the fetch only happens when the branch has moved.
#
# The git directory lives in /state, outside the served tree -- a .git under
# /srv/site would be served by Caddy. The tree is updated in place rather than
# swapped by rename: gaa-web bind-mounts the directory, and a renamed
# directory would leave it serving the old inode forever.

set -eu

REPO="${REPO:-https://github.com/k5cents/fantasy.git}"
BRANCH="${BRANCH:-site}"
INTERVAL="${INTERVAL:-120}"
STATE="${STATE:-/state}"
SITE="${SITE:-/srv/site}"
REF="refs/remotes/origin/$BRANCH"

log() { echo "$(date '+%F %T') $*"; }

# Bare, then told it has a work tree: `git init` with GIT_DIR exported would
# make its own idea of where the tree is.
[ -d "$STATE/site.git" ] || {
  git init -q --bare "$STATE/site.git"
  git --git-dir="$STATE/site.git" config core.bare false
}
export GIT_DIR="$STATE/site.git"
export GIT_WORK_TREE="$SITE"

while :; do
  remote=$(git ls-remote "$REPO" "refs/heads/$BRANCH" | cut -f1) || remote=""
  have=$(git rev-parse -q --verify "$REF" 2>/dev/null || true)

  if [ -z "$remote" ]; then
    log "ls-remote failed or no $BRANCH branch; keeping what is served"
  elif [ "$remote" != "$have" ]; then
    # Fetched into a remote-tracking ref, not a local branch: git refuses to
    # fetch into the branch a non-bare repo has checked out.
    if git fetch -q --depth 1 "$REPO" "+refs/heads/$BRANCH:$REF" \
       && git cat-file -e "$REF:index.html" \
       && git cat-file -e "$REF:assets/app.js"; then
      # reset --hard overwrites what `make site` may have rsynced and removes
      # files the last deploy had and this one doesn't; clean catches
      # leftovers git never tracked. data/ is excluded out of caution: it is
      # never in the branch and is served from its own mount.
      git reset -q --hard "$REF"
      git clean -qfd -e data/
      log "deployed $(git log -1 --format=%s "$REF") ($remote)"
      git gc -q --prune=now --auto
    else
      log "fetch of $remote failed or looks incomplete; keeping what is served"
    fi
  fi
  sleep "$INTERVAL"
done
