#!/bin/bash
# Installs guacamole-client on macOS from a GitHub release.
#
#   curl -fsSL https://raw.githubusercontent.com/emin100/guacamole-client/<tag>/tools/install.sh | bash
#   bash install.sh [v2.0.0]
#
# Runs as the current user (no sudo). The zip is checked against the
# release's SHA256SUMS before anything in the target folder is touched, and
# the previous app is kept as <name>.app.bak.
#
# Environment:
#   GUAC_REPO           owner/name of the repository (default emin100/guacamole-client)
#   GUAC_APPS_DIR       target folder (default /Applications)
#   GUAC_API_BASE       tests only: GitHub API base URL
#   GUAC_DOWNLOAD_BASE  tests only: release download base URL
#
# Everything runs inside main(), called on the last line, so a download of
# this script that is cut off under `curl | bash` runs nothing.
set -euo pipefail

APP_NAME="guacamole-client"

TMP_DIR=""
STAGE_DIR=""
DEST=""
BAK=""
HELD_BAK=""
SWAPPING=0
HAD_OLD=0

die() {
  echo "Error: $*" >&2
  exit 1
}

# True for anything at the path, a dangling symlink included.
exists() {
  [[ -e "$1" || -L "$1" ]]
}

quote() {
  printf '%q' "$1"
}

# Undoes a half-done swap: the old app back to DEST, the earlier backup back
# to BAK. Decides by what exists on disk, so a signal between a mv and the
# line after it cannot make it skip a step. HAD_OLD is set before the old app
# is moved, so it may be 1 although the move never ran; DEST then still exists.
restore() {
  if [[ "$HAD_OLD" == 1 ]] && ! exists "$DEST" && exists "$BAK"; then
    mv "$BAK" "$DEST" && echo "Restored the previous app to $DEST" >&2
  fi
  if [[ -n "$HELD_BAK" ]] && ! exists "$BAK" && exists "$HELD_BAK"; then
    mv "$HELD_BAK" "$BAK"
  fi
  if [[ "$HAD_OLD" == 1 ]] && ! exists "$DEST"; then
    echo "The previous app could not be put back; it is at $BAK" >&2
  fi
}

cleanup() {
  local status=$?
  trap '' INT TERM HUP
  set +e
  if [[ "$SWAPPING" == 1 ]]; then restore; fi
  if [[ -n "$STAGE_DIR" && -d "$STAGE_DIR" ]]; then
    # The earlier backup may be deleted only once the old app has become the
    # new backup, i.e. after a finished swap that replaced an app.
    if exists "$HELD_BAK" && ! [[ "$SWAPPING" == 0 && "$HAD_OLD" == 1 ]]; then
      echo "The earlier backup could not be put back; it is in $STAGE_DIR" >&2
    else
      rm -rf "$STAGE_DIR"
    fi
  fi
  if [[ -n "$TMP_DIR" && -d "$TMP_DIR" ]]; then rm -rf "$TMP_DIR"; fi
  exit "$status"
}

# Refuses symlinks in the bundle that point outside it: xattr -cr and
# codesign --deep would otherwise write through them.
check_links() {
  local root list link target dir real name
  root="$(CDPATH='' cd -P -- "$1" && pwd -P)"
  list="$TMP_DIR/links"
  # $(readlink) and $(dirname) drop trailing newlines, so a name or link
  # target with a newline would be checked as another path. find sees the
  # raw bytes.
  local nl=$'\n' found
  found="$(find "$1" \( -name "*$nl*" -o -type l -lname "*$nl*" \) -print -quit)" || die "could not list the app bundle"
  [[ -z "$found" ]] || die "newline in a path in the app bundle"
  find "$1" -type l -print0 >"$list" || die "could not list the app bundle"
  while IFS= read -r -d '' link; do
    name="${link#"$1"/}"
    target="$(readlink -- "$link")" || die "unreadable symlink in the app bundle: $name"
    case "$target" in
      /*) die "absolute symlink in the app bundle: $name -> $target" ;;
      . | .. | */. | */..) die "symlink to a parent folder in the app bundle: $name -> $target" ;;
    esac
    if [[ -d "$link" ]]; then
      # A link to a folder: resolve all of it (cd follows the link).
      real="$(CDPATH='' cd -P -- "$link" 2>/dev/null && pwd -P)" || die "unresolvable symlink in the app bundle: $name -> $target"
    else
      dir="$(dirname -- "$link")/$(dirname -- "$target")"
      real="$(CDPATH='' cd -P -- "$dir" 2>/dev/null && pwd -P)" || die "dangling symlink in the app bundle: $name -> $target"
      real="$real/x"
    fi
    case "$real" in
      "$root"/?*) ;;
      *) die "symlink points outside the app bundle: $name -> $target" ;;
    esac
  done <"$list"
}

main() {
  trap cleanup EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM HUP

  local repo="${GUAC_REPO:-emin100/guacamole-client}"
  local apps_dir="${GUAC_APPS_DIR:-/Applications}"
  local api_base="${GUAC_API_BASE:-https://api.github.com}"
  local download_base="${GUAC_DOWNLOAD_BASE:-https://github.com}"

  if [[ "$(uname -s)" != "Darwin" ]]; then
    echo "Running on a non-macOS system."
    echo "This installer supports macOS only. Packages for other systems: https://github.com/$repo/releases"
    exit 0
  fi

  if [[ "$(id -u)" == 0 ]]; then
    die "do not run this installer as root or with sudo; it is not needed. Run it as your own user."
  fi

  local cmd
  for cmd in curl shasum unzip codesign xattr pgrep awk mktemp find readlink chmod; do
    command -v "$cmd" >/dev/null 2>&1 || die "required command not found: $cmd"
  done

  local repo_re='^[A-Za-z0-9_-][A-Za-z0-9_.-]*/[A-Za-z0-9_-][A-Za-z0-9_.-]*$'
  local https_re='^https://[A-Za-z0-9.-]+(:[0-9]+)?(/[A-Za-z0-9._/-]*)?$'
  local loopback_re='^http://127\.0\.0\.1(:[0-9]+)?(/[A-Za-z0-9._/-]*)?$'
  local tag_re='^v[0-9]+\.[0-9]+\.[0-9]+([-+][0-9A-Za-z.-]+)?$'
  local sha_re='^[0-9a-fA-F]{64}$'

  [[ "$repo" =~ $repo_re ]] || die "GUAC_REPO must look like owner/name, got: $repo"

  # HTTPS only, also after redirects. Plain http is accepted only when both
  # bases are on the loopback address, which is what the tests use.
  local proto
  if [[ "$api_base" =~ $https_re && "$download_base" =~ $https_re ]]; then
    proto="=https"
  elif [[ "$api_base" =~ $loopback_re && "$download_base" =~ $loopback_re ]]; then
    proto="=http"
  else
    die "base URLs must both be https:// (or both http://127.0.0.1 for tests): $api_base $download_base"
  fi
  # -q first: ignore ~/.curlrc (it could turn off certificate checks).
  local curl_cmd=(curl -q -fsSL --proto "$proto" --proto-redir "$proto" --tlsv1.2
    --connect-timeout 20 --speed-limit 1024 --speed-time 60)

  [[ -d "$apps_dir" ]] || die "target folder does not exist: $apps_dir"
  apps_dir="$(CDPATH='' cd -P -- "$apps_dir" && pwd -P)"
  DEST="$apps_dir/$APP_NAME.app"
  BAK="$DEST.bak"
  if [[ ! -w "$apps_dir" ]]; then
    die "$apps_dir is not writable by $(id -un). Use an administrator account, or set GUAC_APPS_DIR to a folder you can write to (e.g. GUAC_APPS_DIR=\$HOME/Applications)."
  fi
  local p
  for p in "$DEST" "$BAK"; do
    if [[ -e "$p" && ! -w "$p" ]]; then
      die "$p is not writable by $(id -un), probably left by an earlier 'sudo' install. Remove it once with: sudo rm -rf $(quote "$p")"
    fi
  done
  # A symlink here would count as the old app and push a real .bak out.
  [[ ! -L "$DEST" ]] || die "$DEST is a symlink; remove it first"
  local d
  for d in "$apps_dir/.$APP_NAME."*; do
    if [[ -d "$d" ]]; then
      echo "Note: $d is left from an interrupted install and may hold an earlier backup; check it and remove it." >&2
    fi
  done

  # Version: the argument, or the latest release.
  local tag json
  if [[ $# -gt 1 ]]; then
    die "usage: install.sh [tag, e.g. v2.0.0]"
  elif [[ $# -eq 1 ]]; then
    tag="$1"
    [[ "$tag" == v* ]] || tag="v$tag"
    echo "Requested release of $repo: $tag"
  else
    json="$("${curl_cmd[@]}" "$api_base/repos/$repo/releases/latest")" || die "could not read the latest release of $repo"
    tag="$(printf '%s\n' "$json" | grep -o '"tag_name"[[:space:]]*:[[:space:]]*"[^"]*"' | head -n 1 | sed -E 's/.*"([^"]*)"$/\1/' || true)"
    [[ -n "$tag" ]] || die "no tag_name in the latest release of $repo"
    echo "Latest release of $repo: $tag"
  fi
  [[ "$tag" =~ $tag_re ]] || die "not a release tag: $tag"
  local version="${tag#v}"

  # Forge names the Intel build x64.
  local arch
  case "$(uname -m)" in
    arm64) arch="arm64" ;;
    x86_64) arch="x64" ;;
    *) die "unsupported architecture: $(uname -m)" ;;
  esac
  local zip="$APP_NAME-darwin-$arch-$version.zip"
  local url_base="$download_base/$repo/releases/download/$tag"

  TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/guacamole-install.XXXXXX")"

  echo "Downloading $zip"
  "${curl_cmd[@]}" -o "$TMP_DIR/$zip" "$url_base/$zip" || die "download failed: $url_base/$zip"
  "${curl_cmd[@]}" -o "$TMP_DIR/SHA256SUMS" "$url_base/SHA256SUMS" || die "download failed: $url_base/SHA256SUMS (releases without SHA256SUMS cannot be installed with this script)"

  local expected actual
  expected="$(awk -v f="$zip" '$2 == f || $2 == "*" f { print $1 }' "$TMP_DIR/SHA256SUMS")"
  [[ -n "$expected" ]] || die "$zip is not listed in SHA256SUMS; nothing was changed"
  [[ "$expected" =~ $sha_re ]] || die "SHA256SUMS has no single valid checksum for $zip; nothing was changed"
  expected="$(printf '%s' "$expected" | tr '[:upper:]' '[:lower:]')"
  actual="$(shasum -a 256 "$TMP_DIR/$zip" | awk '{ print $1 }')"
  if [[ "$actual" != "$expected" ]]; then
    die "checksum mismatch for $zip (expected $expected, got $actual); nothing was changed"
  fi
  echo "Checksum OK: $actual"

  mkdir "$TMP_DIR/extract"
  unzip -q -n "$TMP_DIR/$zip" -d "$TMP_DIR/extract" </dev/null || die "could not unzip $zip"
  local new_app="$TMP_DIR/extract/$APP_NAME.app"
  if [[ -L "$new_app" || ! -d "$new_app" ]]; then
    die "$APP_NAME.app not found in $zip"
  fi
  check_links "$new_app"
  local plist="$new_app/Contents/Info.plist"
  [[ -f "$plist" && ! -L "$plist" ]] || die "Info.plist not found in $APP_NAME.app"
  local bundle_version
  bundle_version="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$plist" 2>/dev/null || true)"
  if [[ "$bundle_version" != "$version" ]]; then
    die "app version '$bundle_version' does not match release $tag; nothing was changed"
  fi

  # Other local users must not be able to change the installed app.
  chmod -R go-w "$new_app"
  # The release is not signed with a Developer ID: clear quarantine and sign
  # ad hoc, as the original installer did, on the copy in the temp folder.
  xattr -cr "$new_app"
  codesign --force --deep --sign - "$new_app" || die "codesign failed"

  if pgrep -f "/$APP_NAME\.app/Contents/MacOS/" >/dev/null 2>&1; then
    die "$APP_NAME is running. Quit the app first, then run the installer again."
  fi

  # Move the app into a private folder inside the target folder first (a copy
  # when the temp folder is on another volume), so the swap is only renames
  # within one folder.
  STAGE_DIR="$(mktemp -d "$apps_dir/.$APP_NAME.XXXXXX")"
  mv "$new_app" "$STAGE_DIR/$APP_NAME.app" || die "could not copy the app to $apps_dir"
  HELD_BAK="$STAGE_DIR/previous.app.bak"

  # The earlier backup is set aside, not deleted, until the new app is in
  # place: it may be the only copy left by an interrupted run.
  # restore() and cleanup() look at what exists, not at flags set after a mv.
  SWAPPING=1
  if exists "$BAK"; then
    mv "$BAK" "$HELD_BAK" || die "could not move the old backup $BAK aside; nothing was changed"
  fi
  if exists "$DEST"; then
    HAD_OLD=1
    mv "$DEST" "$BAK" || die "could not move $DEST aside; nothing was changed"
  fi
  # A mv onto an existing folder would put the app inside it.
  exists "$DEST" && die "$DEST appeared during the install (another installer running?)"
  mv "$STAGE_DIR/$APP_NAME.app" "$DEST" || die "could not move the new app to $DEST"
  # Nothing replaced the earlier backup (no app was installed): keep it.
  if [[ "$HAD_OLD" == 0 ]] && exists "$HELD_BAK"; then
    mv "$HELD_BAK" "$BAK" || die "installed $DEST, but could not put the earlier backup back to $BAK"
  fi
  SWAPPING=0

  echo "Installed $APP_NAME $version to $DEST"
  if [[ "$HAD_OLD" == 1 ]]; then
    echo "The previous version is kept at $BAK"
    echo "To roll back, quit the app, then run: rm -rf $(quote "$DEST") && mv $(quote "$BAK") $(quote "$DEST")"
  fi
}

main "$@"
