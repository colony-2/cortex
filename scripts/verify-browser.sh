#!/usr/bin/env bash
# Nix Chromium includes Fontconfig libraries, but needs explicit font discovery
# when the worker is not a NixOS desktop. Keep setup local to each browser task.
set -euo pipefail

if [[ "$(uname -s)" == Darwin ]]; then
  export CORTEX_PLAYWRIGHT_BROWSERS_PATH="${CORTEX_PLAYWRIGHT_BROWSERS_PATH:-$HOME/.cache/ms-playwright}"
  export PLAYWRIGHT_BROWSERS_PATH="$CORTEX_PLAYWRIGHT_BROWSERS_PATH"
  PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=0 pnpm --filter @colony2/app exec playwright install chromium
  CORTEX_CHROMIUM="$(pnpm --filter @colony2/app exec node -p 'require("@playwright/test").chromium.executablePath()')"
  test -x "$CORTEX_CHROMIUM"
  export CORTEX_CHROMIUM
  exec "$@"
fi

font_root="$(nix build --no-link --print-out-paths github:NixOS/nixpkgs/2ad48bb4ab952d317de4a966aa0af5822c5d3d34#dejavu_fonts)"
[[ "$font_root" =~ ^/nix/store/[a-z0-9]{32}-[A-Za-z0-9.+_-]+$ ]]
[[ -d "$font_root/share/fonts" ]]
[[ -n "$(find "$font_root/share/fonts" -name '*.ttf' -print -quit)" ]]

font_scratch="$(mktemp -d /tmp/cortex-verify-fonts.XXXXXXXX)"
trap 'rm -rf "$font_scratch"' EXIT
export FONTCONFIG_FILE="$font_scratch/fonts.conf"
unset FONTCONFIG_PATH
# A directory alone makes missing UI/monospace families fall back to the first
# font in the closure (the math font). Resolve generic families deliberately.
cat > "$FONTCONFIG_FILE" <<EOF
<fontconfig>
  <dir>$font_root/share/fonts</dir>
  <cachedir>$font_scratch/cache</cachedir>
  <alias><family>sans-serif</family><prefer><family>DejaVu Sans</family></prefer></alias>
  <alias><family>system-ui</family><prefer><family>DejaVu Sans</family></prefer></alias>
  <alias><family>serif</family><prefer><family>DejaVu Serif</family></prefer></alias>
  <alias><family>monospace</family><prefer><family>DejaVu Sans Mono</family></prefer></alias>
</fontconfig>
EOF

"$@"
