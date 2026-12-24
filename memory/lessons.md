# Lessons

## Updating the Ask practice board Git pin

- Update `web/app/package.json` and regenerate `pnpm-lock.yaml` together with a full `pnpm install --no-frozen-lockfile`. When the store was empty, `--lockfile-only` reached Ask's `prepack` without installing `tsc`.
- Keep custom pnpm stores outside the Cortex checkout. With a store inside it, Ask's nested pnpm install picked up the Cortex workspace instead of using the board's own lockfile.
- Verify the new pin in a fresh checkout with an empty external store. Check that the frozen install leaves `pnpm-lock.yaml` unchanged and produces the board's `dist/index.js` and `dist/style.css`; pnpm can exit successfully with those exports missing if scripts are disabled. For a packaging-only change, compare the built board files against the previous pin before treating it as a UI change.
