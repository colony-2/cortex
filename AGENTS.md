# Cortex

## Build from source

Keep the standard build working from a fresh checkout: `pnpm install --frozen-lockfile && make web-embed && bash scripts/go.sh install ./server/cmd/cortex`. Do not make it depend on a separate dependency-preparation script or a generated local dependency directory. Use the pnpm version pinned in `package.json` and leave scripts enabled for the Ask board's Git preparation.

See [Ask board provenance](web/app/ask-board-provenance.md) for the dependency pin and [build lessons](memory/lessons.md) for lockfile updates and clean-install verification.
