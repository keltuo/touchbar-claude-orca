#!/bin/sh
# Checks a commit and its whole history before it goes to a PUBLIC repository: every file in every
# commit (text, and the strings inside images and other binaries), every commit message, every
# author and committer, and the tagger and message of annotated tags on those commits.
#
#   sh scripts/privacy-check.sh <commit> [<base>]   exit 0: clean; exit 1: prints each hit
#
# With <base>, only the commits after it (<base>..<commit>), e.g. your own commits on a branch
# whose older history is public already.
#
# It looks for home folder paths, e-mail addresses (other than GitHub noreply, Anthropic's noreply,
# example.com and git@host SSH remotes), private keys and tokens, and in a plugin (orca-plugin.json
# at the root) files the Orca plugin directory refuses (executables, symlinks, archives, native
# modules, TTF/OTF fonts), and every extended regex in .release-denylist
# (one per line, # for comments; case-insensitive). Keep .release-denylist out of Git: it names
# what must not be published (company names, real names, internal hosts...).
# The identity in `git config touchbar.publicIdentity` is allowed as a commit's author and
# committer, and only there.
set -e
cd "$(git rev-parse --show-toplevel)"   # .release-denylist sits at the root of the repository
target=${1:?usage: $0 <commit> [<base>]}
base=${2:-}
PUBLIC=$(git config --get touchbar.publicIdentity || true)
git rev-parse --verify --quiet "$target^{commit}" >/dev/null || { echo "privacy-check: no such commit: $target" >&2; exit 2; }

tmp=${TMPDIR:-/tmp}; pats=$(mktemp "$tmp/privacy-check.XXXXXX"); found=$(mktemp "$tmp/privacy-check.XXXXXX")
trap 'rm -f "$pats" "$found"' EXIT
cat > "$pats" <<'EOF'
/Users/[A-Za-z0-9._-]+
/home/[A-Za-z0-9._-]+/
[A-Za-z]:\\Users\\
-----BEGIN [A-Z ]*PRIVATE KEY
ghp_[A-Za-z0-9]{20,}
github_pat_[A-Za-z0-9_]{20,}
glpat-[A-Za-z0-9_-]{20,}
sk-ant-[A-Za-z0-9_-]{20,}
sk-[A-Za-z0-9]{32,}
AKIA[0-9A-Z]{16}
xox[abposr]-[A-Za-z0-9-]{10,}
(password|passwd|secret|api[_-]?key|access[_-]?token)["' ]*[:=]["' ]*[A-Za-z0-9/+_.-]{10,}
EOF
if [ -f .release-denylist ]; then
  grep -v '^[[:space:]]*#' .release-denylist | grep -v '^[[:space:]]*$' >> "$pats" || true
fi
EMAIL='[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}'
# noreply addresses, examples, and SSH remotes like git@github.com (not anybody's e-mail).
ALLOWED='@(users\.noreply\.github\.com|anthropic\.com|example\.(com|org|net))$|^-?git@'

hit() { printf '%s\n' "$*" >> "$found"; }

range=$target; [ -n "$base" ] && range="$base..$target"
for c in $(git rev-list "$range"); do
  short=$(git rev-parse --short "$c")
  # Who made it: anyone but the chosen public identity is checked like text.
  for role in author committer; do
    case $role in author) who=$(git log -1 --format='%an <%ae>' "$c") ;; *) who=$(git log -1 --format='%cn <%ce>' "$c") ;; esac
    [ -n "$PUBLIC" ] && [ "$who" = "$PUBLIC" ] && continue
    printf '%s\n' "$who" | grep -q -i -E -f "$pats" && hit "$short $role: $who"
    printf '%s\n' "$who" | grep -o -E "$EMAIL" | grep -v -i -E "$ALLOWED" | sort -u |
      while IFS= read -r e; do hit "$short $role: e-mail address $e (not the public identity)"; done
  done
  # What it says.
  body=$(git log -1 --format=%B "$c")
  printf '%s\n' "$body" | grep -i -E -f "$pats" | while IFS= read -r l; do hit "$short message: $l"; done
  printf '%s\n' "$body" | grep -o -E "$EMAIL" | grep -v -i -E "$ALLOWED" | sort -u |
    while IFS= read -r e; do hit "$short message: e-mail address $e"; done

  # Every file in it. A plugin (orca-plugin.json at the root) also gets the Orca plugin
  # directory's file rules.
  plugin=no; git cat-file -e "$c:orca-plugin.json" 2>/dev/null && plugin=yes
  git ls-tree -r "$c" | while read -r mode type obj path; do
    if [ "$plugin" = yes ]; then
      case "$mode" in
        120000) hit "$short $path: symlink (the Orca plugin directory refuses them)"; continue ;;
        100755) hit "$short $path: executable file (the Orca plugin directory refuses them)" ;;
      esac
      case "$path" in
        *.exe|*.dll|*.so|*.dylib|*.node|*.zip|*.tar|*.tgz|*.gz|*.7z|*.rar|*.ttf|*.otf|*.jar|*.wasm)
          hit "$short $path: file type the Orca plugin directory refuses" ;;
      esac
    fi
    [ "$mode" = 120000 ] && continue
    if git cat-file -p "$obj" | LC_ALL=C grep -q -I . 2>/dev/null; then
      text=$(git cat-file -p "$obj")
    else
      # Binaries: their readable runs of 6+ characters (PNG text chunks, EXIF, embedded paths...).
      text=$(git cat-file -p "$obj" | LC_ALL=C tr -c '[:print:]' '\n' | LC_ALL=C grep -E '.{6,}' || true)
    fi
    printf '%s\n' "$text" | LC_ALL=C grep -n -i -E -f "$pats" | cut -c1-160 |
      while IFS= read -r l; do hit "$short $path:$l"; done
    printf '%s\n' "$text" | LC_ALL=C grep -o -E "$EMAIL" | grep -v -i -E "$ALLOWED" | sort -u |
      while IFS= read -r e; do hit "$short $path: e-mail address $e"; done
  done
done

# Annotated tags on these commits are published too: their tagger and message.
for c in $(git rev-list "$range"); do
  for t in $(git tag --points-at "$c"); do
    [ "$(git cat-file -t "refs/tags/$t")" = tag ] || continue   # a lightweight tag carries nothing
    who=$(git for-each-ref --format='%(taggername) %(taggeremail)' "refs/tags/$t")
    if [ -z "$PUBLIC" ] || [ "$who" != "$PUBLIC" ]; then
      printf '%s\n' "$who" | grep -q -i -E -f "$pats" && hit "tag $t tagger: $who"
      printf '%s\n' "$who" | grep -o -E "$EMAIL" | grep -v -i -E "$ALLOWED" | sort -u |
        while IFS= read -r e; do hit "tag $t tagger: e-mail address $e (not the public identity)"; done
    fi
    msg=$(git for-each-ref --format='%(contents)' "refs/tags/$t")
    printf '%s\n' "$msg" | grep -i -E -f "$pats" | while IFS= read -r l; do hit "tag $t message: $l"; done
    printf '%s\n' "$msg" | grep -o -E "$EMAIL" | grep -v -i -E "$ALLOWED" | sort -u |
      while IFS= read -r e; do hit "tag $t message: e-mail address $e"; done
  done
done

if [ -s "$found" ]; then
  echo "privacy-check: $(sort -u "$found" | wc -l | tr -d ' ') finding(s) in $target and its history:" >&2
  sort -u "$found" | sed 's/^/  /' >&2
  exit 1
fi
n=$(git rev-list --count "$range")
echo "privacy-check: clean ($n commit(s), $(git ls-tree -r --name-only "$target" | wc -l | tr -d ' ') file(s); denylist: $( [ -f .release-denylist ] && grep -cv '^[[:space:]]*\(#\|$\)' .release-denylist || echo 0 ) pattern(s))"
