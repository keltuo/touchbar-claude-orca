#!/bin/sh
# Releases a new version of the plugin. The Orca plugin directory lists the newest vX.Y.Z tag of
# this repository, pinned to its commit, usually within an hour.
#
#   sh scripts/release.sh <version>      e.g. sh scripts/release.sh 0.2.1
#
# This repository is PUBLIC. Nothing is pushed unless scripts/privacy-check.sh passes on the whole
# history and you say yes. Once per clone:
#   git config user.name  "<name>"                  # the identity your commits here carry
#   git config user.email "<public e-mail>"
#   git config touchbar.publicIdentity "<name> <public e-mail>"
#   and a .release-denylist with the private words to look for (it stays out of Git).
set -e
cd "$(git rev-parse --show-toplevel)"

VERSION=$1
die() { echo "release: $*" >&2; exit 1; }
echo "$VERSION" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' || die "usage: sh scripts/release.sh <version, e.g. 0.2.1>"
git diff --quiet && git diff --cached --quiet || die "commit or stash your changes first"
[ "$(git rev-parse --abbrev-ref HEAD)" = main ] || die "release from main"
# Release only what GitHub has, plus nothing: a stale clone would tag old content (and a published
# tag can never move again).
git fetch -q origin main || die "can't reach origin to check you're up to date"
[ "$(git rev-list --count HEAD..origin/main)" = 0 ] || die "origin/main has commits you don't have: run git pull --ff-only first"
[ "$(git rev-list --count origin/main..HEAD)" = 0 ] || die "you have commits that aren't on origin/main: push them first"
git rev-parse -q --verify "refs/tags/v$VERSION" >/dev/null && die "v$VERSION exists already; a published version never changes"
[ -f .release-denylist ] || echo "release: warning: no .release-denylist, so only the generic checks run" >&2

ORCA=$(command -v orca 2>/dev/null || echo /Applications/Orca.app/Contents/Resources/bin/orca)
"$ORCA" plugin install --help >/dev/null 2>&1 || die "the Orca command line tool was not found"

# 1. The version in the manifest is the one being released.
current=$(python3 -c 'import json; print(json.load(open("orca-plugin.json"))["version"])')
if [ "$current" != "$VERSION" ]; then
  python3 - "$VERSION" <<'PY'
import json, sys
m = json.load(open("orca-plugin.json"))
m["version"] = sys.argv[1]
with open("orca-plugin.json", "w") as f:
    json.dump(m, f, indent=2, ensure_ascii=False)
    f.write("\n")
PY
  git commit -q -m "v$VERSION" -- orca-plugin.json
  echo "Set the version to $VERSION (committed)."
fi

# 2. Orca's own checks, then the privacy check over everything that would be public.
"$ORCA" plugin validate . --json >/dev/null || die "orca plugin validate failed"
"$ORCA" plugin test . >/dev/null 2>&1 || die "orca plugin test failed (run: orca plugin test .)"
sh scripts/privacy-check.sh HEAD || die "privacy check failed: nothing was pushed (the version commit stays local)"

echo
echo "Version:  v$VERSION"
echo "Commit:   $(git log -1 --format='%h %an <%ae>  %s')"
echo "Remote:   $(git remote get-url origin 2>/dev/null || echo '(no origin)')"
printf "Tag v%s and push main and the tag (public)? [y/N] " "$VERSION"
read -r yes </dev/tty || yes=""
case "$yes" in y|Y|yes) ;; *) echo "Nothing pushed."; exit 0 ;; esac

git tag -a "v$VERSION" -m "v$VERSION"
# The tag is public too (its tagger): check it before it leaves.
sh scripts/privacy-check.sh HEAD || { git tag -d "v$VERSION" >/dev/null; die "privacy check failed on the tag: nothing was pushed"; }
# Both or neither: a rejected main must not leave a published tag behind.
git push --atomic origin main "v$VERSION" || { git tag -d "v$VERSION" >/dev/null; die "push failed: nothing was published (the version commit stays local)"; }
repo=$(git remote get-url origin | sed -E 's#^(git@github.com:|https://github.com/)##; s#\.git$##')
echo "Released. Listing status: https://orca.dev/plugins/$repo"
