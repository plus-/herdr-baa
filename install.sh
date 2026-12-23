#!/bin/sh
# herdr-baa's installer, for the Herdr app on macOS:
#
#   curl -fsSL https://raw.githubusercontent.com/plus-/herdr-baa/main/install.sh | sh
#   ./install.sh                  in a clone: installs the clone
#
#   install.sh [--version X.Y.Z] [--from FILE|DIR] [--yes] [--no-models] [--uninstall]
#
# With no clone, it downloads herdr-baa-<version>.tar.gz and SHA256SUMS from the latest GitHub
# release (--version picks one; --from takes a local archive, or a folder holding one, with its
# SHA256SUMS beside it), checks the archive's SHA-256, unpacks it to ~/.local/share/herdr-baa/<version>
# and runs its scripts/setup.sh. That asks before installing what's missing (Homebrew's sox,
# whisper-cpp and node; Piper) and before downloading a dictation model and reading voices.
# Run it again, or click Update in "Voice: settings", to update; the version before stays, and
# comes back if the new one fails to install.
#
#   --yes        install and download without asking
#   --no-models  no model or voice download (Voice: settings has them)
#   --update     what the settings' Update button runs: no question, the dictation key left as it is
#   --uninstall  removes herdr-baa (the dictation key's binding first); models and voices stay
set -eu

# Everything in main, called on the last line: a download cut short runs nothing, and the whole
# script is read before any command could read the rest of it from the pipe.
main() {
repo=plus-/herdr-baa
base="$HOME/.local/share/herdr-baa"
version= from= uninstall=
say() { printf 'herdr-baa: %s\n' "$*"; }
die() { printf 'herdr-baa: %s\n' "$*" >&2; exit 1; }

n=$#
while [ "$n" -gt 0 ]; do
  a=$1; shift; n=$((n - 1))
  case $a in
    --version|--from)
      [ "$n" -ge 1 ] || die "$a needs a value"
      if [ "$a" = --version ]; then version=${1#v}; else from=$1; fi
      shift; n=$((n - 1)) ;;
    --uninstall) uninstall=1 ;;
    -h|--help)
      if [ -f "$0" ]; then sed -n '2,23p' "$0" | sed 's/^# \{0,1\}//'; else echo "see https://github.com/$repo#install"; fi
      exit 0 ;;
    *) set -- "$@" "$a" ;; # setup.sh's
  esac
done

# --- a clone ------------------------------------------------------------------------------------
here=$(dirname "$0")
case $0 in *install.sh) tree=1 ;; *) tree= ;; esac
if [ -n "$tree" ] && [ -f "$here/scripts/setup.sh" ] && [ -z "$version$from" ]; then
  [ -n "$uninstall" ] && exec sh "$here/uninstall.sh"
  exec sh "$here/scripts/setup.sh" --source dev "$@" </dev/null
fi

if [ -n "$uninstall" ]; then
  [ -f "$base/current/uninstall.sh" ] || die "herdr-baa isn't installed in $base"
  exec sh "$base/current/uninstall.sh"
fi

# --- the release archive, checked -----------------------------------------------------------------
command -v tar >/dev/null 2>&1 || die "tar not found"
command -v shasum >/dev/null 2>&1 || die "shasum not found"
mkdir -p "$base"
work=$(mktemp -d "$base/.download.XXXXXX")
trap 'rm -rf "$work"' EXIT
if [ -n "$from" ]; then
  if [ -d "$from" ]; then
    dir=$from
    [ -n "$version" ] || version=$(cd "$dir" && ls herdr-baa-*.tar.gz 2>/dev/null | sed 's/^herdr-baa-//; s/\.tar\.gz$//' | sort -t. -k1,1n -k2,2n -k3,3n | tail -1)
    [ -n "$version" ] || die "no herdr-baa-<version>.tar.gz in $dir"
  else
    dir=$(dirname "$from")
    version=$(basename "$from" | sed -n 's/^herdr-baa-\(.*\)\.tar\.gz$/\1/p')
    [ -n "$version" ] || die "$from isn't named herdr-baa-<version>.tar.gz"
  fi
  name=herdr-baa-$version.tar.gz
  [ -f "$dir/$name" ] || die "no $name in $dir"
  [ -f "$dir/SHA256SUMS" ] || die "no SHA256SUMS beside $dir/$name: nothing installed"
  cp "$dir/$name" "$dir/SHA256SUMS" "$work/"
else
  command -v curl >/dev/null 2>&1 || die "curl not found"
  if [ -z "$version" ]; then
    url=$(curl -fsSLI -o /dev/null -w '%{url_effective}' "https://github.com/$repo/releases/latest") ||
      die "could not reach https://github.com/$repo/releases/latest"
    version=${url##*/}; version=${version#v}
    case $version in [0-9]*.[0-9]*.[0-9]*) ;; *) die "no release of $repo yet (https://github.com/$repo/releases)" ;; esac
  fi
  name=herdr-baa-$version.tar.gz
  dl=https://github.com/$repo/releases/download/v$version
  say "downloading $name"
  curl -fsSL "$dl/$name" -o "$work/$name" || die "could not download $dl/$name (is there a release v$version?)"
  curl -fsSL "$dl/SHA256SUMS" -o "$work/SHA256SUMS" || die "could not download $dl/SHA256SUMS"
fi
want=$(awk -v f="$name" '$2 == f || $2 == "*" f { print $1 }' "$work/SHA256SUMS")
[ -n "$want" ] || die "SHA256SUMS has no line for $name: nothing installed"
[ "$(shasum -a 256 "$work/$name" | cut -d' ' -f1)" = "$want" ] || die "$name doesn't match its SHA-256: nothing installed"

tar -xzf "$work/$name" -C "$work"
new=$work/herdr-baa-$version
[ -f "$new/scripts/setup.sh" ] && [ -f "$new/daemon/baad.mjs" ] || die "$name has no herdr-baa-$version/ with scripts/setup.sh and daemon/baad.mjs"
[ "$(cat "$new/VERSION")" = "$version" ] || die "$name's VERSION isn't $version"

# --- in place, installed; back to the version before if that fails ---------------------------------
prev=$(readlink "$base/current" 2>/dev/null || true)
dest=$base/$version
old=
if [ -e "$dest" ]; then old=$work/old; mv "$dest" "$old"; fi
mv "$new" "$dest"
if ! sh "$dest/scripts/setup.sh" --source release "$@" </dev/null; then
  rm -rf "$dest"
  [ -z "$old" ] || mv "$old" "$dest"
  if [ -n "$prev" ] && [ -e "$base/$prev" ]; then ln -sfn "$prev" "$base/current"; else rm -f "$base/current"; fi
  die "herdr-baa $version not installed (see above)${prev:+: $prev is still the one in use}"
fi

# This version and the one before it; the rest goes.
for d in "$base"/*/; do
  v=$(basename "$d")
  [ "$v" = "$version" ] || [ "$v" = "$prev" ] || [ "$v" = current ] || rm -rf "${d%/}"
done
if [ -n "$prev" ] && [ "$prev" != "$version" ]; then say "updated $prev → $version"; fi
}

main "$@"
