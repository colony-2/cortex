# Lessons

## Updating the Ask practice board Git pin

- Update `web/app/package.json` and regenerate `pnpm-lock.yaml` together with a full `pnpm install --no-frozen-lockfile`. When the store was empty, `--lockfile-only` reached Ask's `prepack` without installing `tsc`.
- Keep custom pnpm stores outside the Cortex checkout. With a store inside it, Ask's nested pnpm install picked up the Cortex workspace instead of using the board's own lockfile.
- Verify the new pin in a fresh checkout with an empty external store. Check that the frozen install leaves `pnpm-lock.yaml` unchanged and produces the board's `dist/index.js` and `dist/style.css`; pnpm can exit successfully with those exports missing if scripts are disabled. For a packaging-only change, compare the built board files against the previous pin before treating it as a UI change.

## Testing review links and replies

- React Markdown presents a URL-encoded `href`. In the relative document-link branch, decode once with `decodeURIComponent`, reject malformed or unsafe targets, and look up the resulting ID exactly. `+` is a literal plus at this stage. Let the review route encode the selected ID as a `document_id` query parameter. Exercise IDs with spaces, Unicode, and literal `+` or `%`, not just plain ASCII paths.
- A closed `<details>` still mounts its children. Assert no stored-file requests before opening the viewer, and for a standalone summary preview assert that only the selected file ID is requested before and after dismissal. Check IDs rather than request counts. Exercise the viewer's **Close** button separately from browser Back: Back can pass even when Close selects the primary document instead of restoring the draft and collapsed layout.
- A receipt from a permissive browser stub proves transport, not native compatibility. Use the Draft 2020-12 response schemas included in the Adaptive5 review fixtures to validate the entire payload before returning a receipt. After reopening a review, verify that file sharing starts off. Select two files, deselect one, and wait for acceptance before asserting the exact settings sent: the deselected file's setting must be absent, not just unchecked in the UI.
- For destination-specific drafts, leave text and a file selection unsent for one recipient, then send to another. After acceptance, check that the answered request disappears from Drafts and that neither the successor editor nor its accepted payload inherits the old text or file selection.
- In browser tests for inline reviews, assert the exact title in the Thread message subject and the rendered document or prompt separately within the same message. The embedded reader does not repeat the title as a heading. For unchanged-refresh checks, compare the subject and reader positions before and after the refresh.
