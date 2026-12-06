#!/usr/bin/env bash
# Fork-local iOS TestFlight pipeline.
#
# Keeps the expensive artifacts (Pods, DerivedData, prebuilt SPM checkouts) on
# disk so repeat builds only redo what actually changed:
#   prebuild  -> only when app.config.ts / plugins / package.json change
#   pod install -> only when Podfile.lock and Pods/Manifest.lock disagree
#   compile   -> incremental against the persistent DerivedData below
#
# Usage: scripts/build-testflight.sh [--upload]
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP="$REPO_ROOT/apps/mobile"
IOS="$APP/ios"
STATE="$REPO_ROOT/.t3/build"
DERIVED="${DERIVED_DIR:-$REPO_ROOT/.t3/DerivedData}"
SOURCE_PACKAGES="${SOURCE_PACKAGES_DIR:-$REPO_ROOT/.t3/SourcePackages}"
ARCHIVE="${ARCHIVE_PATH:-$REPO_ROOT/.t3/T3Code.xcarchive}"
EXPORT_DIR="$REPO_ROOT/.t3/export"

BUNDLE_ID="${BUNDLE_ID:-com.lhh.t3code}"
TEAM="${TEAM:-XU2H3G5B33}"
VARIANT="${VARIANT:-production}"
CONFIG="${CONFIG:-Release}"
UPLOAD=0
[ "${1:-}" = "--upload" ] && UPLOAD=1

mkdir -p "$STATE" "$DERIVED" "$SOURCE_PACKAGES" "$EXPORT_DIR"

export EXPO_NO_TELEMETRY=1 EXPO_NO_GIT_STATUS=1
export GIT_CONFIG_GLOBAL="$REPO_ROOT/.t3/gitconfig"
export APP_VARIANT="$VARIANT"
export T3CODE_IOS_TEAM="$TEAM"
export T3CODE_IOS_PERSONAL_TEAM=1
export T3CODE_IOS_PERSONAL_TEAM_BUNDLE_ID="$BUNDLE_ID"

hash_of() {
  { for path in "$@"; do
      if [ -f "$path" ]; then shasum "$path"
      elif [ -d "$path" ]; then find "$path" -type f -print0 | sort -z | xargs -0 shasum
      fi
    done
  } | shasum | cut -d' ' -f1
}

# --- prebuild (cheap when nothing changed) ------------------------------------
PREBUILD_HASH="$(hash_of "$APP/app.config.ts" "$APP/package.json" "$APP/plugins" "$REPO_ROOT/.env")-$VARIANT-$BUNDLE_ID-$TEAM"
PREBUILD_STAMP="$STATE/prebuild.stamp"
if [ ! -d "$IOS" ] || [ "$(cat "$PREBUILD_STAMP" 2>/dev/null)" != "$PREBUILD_HASH" ]; then
  echo "==> prebuild (native config changed)"
  if [ "${CLEAN:-0}" = "1" ]; then
    (cd "$APP" && ./node_modules/.bin/expo prebuild --platform ios --clean --no-install)
  else
    # Incremental prebuild keeps Pods and DerivedData; only use CLEAN=1 when a
    # new native module or plugin needs a fresh ios/ tree.
    (cd "$APP" && ./node_modules/.bin/expo prebuild --platform ios --no-install)
  fi
  echo "$PREBUILD_HASH" > "$PREBUILD_STAMP"
  # A clean prebuild drops Pods with the project; an incremental one keeps them.
  if [ "${CLEAN:-0}" = "1" ]; then rm -f "$IOS/Podfile.lock"; fi
  # prebuild rewrites Podfile from the template; keep the local CDN mirror as its source.
  if ! grep -q "127.0.0.1:8900" "$IOS/Podfile"; then
    printf "source 'http://127.0.0.1:8900/'\n" | cat - "$IOS/Podfile" > "$IOS/Podfile.tmp"
    mv "$IOS/Podfile.tmp" "$IOS/Podfile"
  fi
else
  echo "==> prebuild skipped (cache hit)"
fi

# Bump CFBundleVersion in place: prebuild is the only thing that rewrites the
# whole Xcode project, and re-running it just to change a version invalidates
# every compiled pod.
if [ -n "${T3CODE_MOBILE_BUILD_NUMBER:-}" ]; then
  APP_NAME="$(basename "$(find "$IOS" -maxdepth 1 -name '*.xcodeproj' | head -1)" .xcodeproj)"
  PLIST="$IOS/$APP_NAME/Info.plist"
  if [ -f "$PLIST" ]; then
    plutil -replace CFBundleVersion -string "$T3CODE_MOBILE_BUILD_NUMBER" "$PLIST"
    echo "==> build number $T3CODE_MOBILE_BUILD_NUMBER"
  fi
fi

# --- pods (only when the lock moved) ------------------------------------------
# cdn.cocoapods.org redirects podspecs to cdn.jsdelivr.net, which this network
# resets. The local mirror proxies those paths through the fastly edge.
MIRROR_PID=""
if ! curl -sf --max-time 2 http://127.0.0.1:8900/all_pods_versions_0_8_4.txt >/dev/null; then
  node "$REPO_ROOT/scripts/lib/cocoapods-mirror.cjs" >/dev/null 2>&1 &
  MIRROR_PID=$!
  for _ in $(seq 1 40); do
    curl -sf --max-time 2 http://127.0.0.1:8900/all_pods_versions_0_8_4.txt >/dev/null && break
    sleep 0.5
  done
fi

if [ ! -f "$IOS/Pods/Manifest.lock" ] || ! cmp -s "$IOS/Podfile.lock" "$IOS/Pods/Manifest.lock"; then
  echo "==> pod install"
  (cd "$IOS" && HOME="$REPO_ROOT/.t3/home" COCOAPODS_CDN_MAX_CONCURRENCY=8 /opt/homebrew/bin/pod install)
else
  echo "==> pod install skipped (cache hit)"
fi

if [ -n "$MIRROR_PID" ]; then kill "$MIRROR_PID" 2>/dev/null || true; fi

# Local SwiftPM mirrors: pin Clerk by revision. A moved local tag otherwise
# conflicts with the revision Xcode recorded in Package.resolved.
CLERK_REV="$(git -C "$REPO_ROOT/.t3/spm/clerk-ios" rev-parse 1.8.0 2>/dev/null || true)"
if [ -n "$CLERK_REV" ] && [ -f "$IOS/Pods/Pods.xcodeproj/project.pbxproj" ]; then
  python3 "$REPO_ROOT/scripts/lib/pin-clerk-revision.py" \
    "$IOS/Pods/Pods.xcodeproj/project.pbxproj" "$CLERK_REV"
fi
find "$IOS" -name Package.resolved -delete 2>/dev/null || true

# --- archive ------------------------------------------------------------------
ASC_CONFIG="${ASC_CONFIG:-$HOME/.config/testflight-release/config.env}"
# shellcheck source=/dev/null
if [ -f "$ASC_CONFIG" ]; then source "$ASC_CONFIG"; fi

SIGNING_ARGS=()
if [ -n "${ASC_KEY_PATH:-}" ]; then
  SIGNING_ARGS=(
    -allowProvisioningUpdates
    -authenticationKeyPath "$ASC_KEY_PATH"
    -authenticationKeyID "$ASC_KEY_ID"
    -authenticationKeyIssuerID "$ASC_ISSUER_ID"
  )
fi

WORKSPACE="$(find "$IOS" -maxdepth 1 -name '*.xcworkspace' | head -1)"
SCHEME="${SCHEME:-$(basename "$WORKSPACE" .xcworkspace)}"
echo "==> archive ($CONFIG, $SCHEME)"
rm -rf "$ARCHIVE"
(cd "$IOS" && xcodebuild \
  -workspace "$WORKSPACE" \
  -scheme "$SCHEME" \
  -configuration "$CONFIG" \
  -destination 'generic/platform=iOS' \
  -archivePath "$ARCHIVE" \
  -derivedDataPath "$DERIVED" \
  -clonedSourcePackagesDirPath "$SOURCE_PACKAGES" \
  -jobs "$(sysctl -n hw.ncpu)" \
  COMPILER_INDEX_STORE_ENABLE=NO \
  ${SIGNING_ARGS[@]+"${SIGNING_ARGS[@]}"} \
  archive)

# --- export -------------------------------------------------------------------
echo "==> export ipa"
cat > "$STATE/ExportOptions.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>method</key><string>app-store-connect</string>
    <key>destination</key><string>export</string>
    <key>teamID</key><string>$TEAM</string>
    <key>signingStyle</key><string>automatic</string>
    <key>manageAppVersionAndBuildNumber</key><false/>
    <key>uploadSymbols</key><true/>
</dict>
</plist>
PLIST

rm -rf "$EXPORT_DIR" && mkdir -p "$EXPORT_DIR"
xcodebuild -exportArchive \
  -archivePath "$ARCHIVE" \
  -exportPath "$EXPORT_DIR" \
  -exportOptionsPlist "$STATE/ExportOptions.plist" \
  "${SIGNING_ARGS[@]}"

IPA="$(find "$EXPORT_DIR" -name '*.ipa' | head -1)"
echo "==> ipa: $IPA"

if [ "$UPLOAD" = "1" ]; then
  echo "==> upload to TestFlight"
  xcrun altool --upload-app -f "$IPA" -t ios \
    --api-key "$ASC_KEY_ID" --api-issuer "$ASC_ISSUER_ID" --p8-file-path "$ASC_KEY_PATH"
fi
