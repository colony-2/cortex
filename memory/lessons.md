# Lessons

## Updating the Ask practice board Git pin

- Update `web/app/package.json` and regenerate `pnpm-lock.yaml` together with a full `pnpm install --no-frozen-lockfile`. When the store was empty, `--lockfile-only` reached Ask's `prepack` without installing `tsc`.
- Keep custom pnpm stores outside the Cortex checkout. With a store inside it, Ask's nested pnpm install picked up the Cortex workspace instead of using the board's own lockfile.
- Verify the new pin in a fresh checkout with an empty external store. Check that the frozen install leaves `pnpm-lock.yaml` unchanged and produces the board's `dist/index.js` and `dist/style.css`; pnpm can exit successfully with those exports missing if scripts are disabled. For a packaging-only change, compare the built board files against the previous pin before treating it as a UI change.

## Verifying Go dependency pins

- After changing Go dependency pins, run `GOWORK=off bash ../scripts/go.sh mod tidy -diff` from `server`, as the [verify suite](../.c2/recipes/hooks/build/verify-suite.yaml) does. Downloads and `go mod verify` can pass while obsolete checksums still fail the tidy gate.

## Replacing the message composer editor

- When removing a dependency, check the [verification hooks](../.c2/recipes/hooks/build/verify-suite.yaml) as well as imports and manifests. The composer gate read and checksum-verified the vendored CritRev archive directly; a passing build alone would not catch that stale requirement.
- Preserve browser assertions for behavior that still applies on the live route. The [composer browser suite](../web/app/tests/new-goal-composer.spec.ts) checks draft restoration, keyboard submission, and image paste and undo through **New message**, without retaining the retired **New goal** fixture or the old editor's DOM selectors.
- Keep MDXEditor's rich-text instance mounted when the user only inspects Markdown source. Remounting can preserve the draft text but clear Undo/Redo. The [desktop and mobile regression](../web/app/tests/new-goal-composer.spec.ts) verifies that both actions still work after switching back without edits.
- MDXEditor can mount its editable root after the surrounding composer. Apply the accessible name and any queued focus when the root registers, including after switching modes. When opening **Request changes**, reveal **Send** after focusing feedback; the [review usability test](../web/app/tests/review-v2-usability.spec.ts) asserts both focus and full button visibility.
- Handle the review send shortcut in the capture phase so it runs before Lexical's key handler. The [mobile inbox regression](../web/app/tests/job-inbox.spec.ts) presses the shortcut from the focused full-screen reply and checks that the response was sent.
- Assert rendered content in rich text and check exact draft text in Markdown source. A rich-text round trip can normalize Markdown syntax or drop the final newline, so a textarea value assertion in rich-text mode does not test draft retention.
- MDXEditor can serialize rich-text boundary spaces as `&#x20;`, which Markdown string trimming does not remove. For composers that trim on submission, check the exact request with padded rich text and keep explicitly authored Markdown source distinct from generated Markdown.
- When removing selectors from a grouped CSS rule, check the computed styles of the remaining elements at the affected breakpoint. Removing the old reply selectors accidentally applied the footer's safe-area padding to the mobile Subject field; viewport fit and font-size assertions still passed.
- When replacing composer labels with icons, check accessible names and keyboard activation separately from touch-target size. The [composer browser tests](../web/app/tests/new-goal-composer.spec.ts) measure the rendered buttons, not the icons: both dimensions must be at least 44 CSS pixels at the mobile viewport.
- A contenteditable `div` can have an accessible label without getting native click-to-focus from it. Use the editor's focus handle and test clicking the label from another control in both modes. The [inbox browser tests](../web/app/tests/job-inbox.spec.ts) also check Tab and Shift+Tab through the body and icon buttons: MDXEditor's list plugin can consume Tab even in a plain paragraph.

## Testing review links and replies

- When a review shows both the document viewer and the composer, select by role as well as accessible name. Both the source region and the editor toggle are named **Markdown source**, so `getByLabel` can match both. The [review changes test](../web/app/tests/review-changes.spec.ts) targets the viewer with `getByRole('region', { name: 'Markdown source', exact: true })` without renaming either control.
- React Markdown presents a URL-encoded `href`. In the relative document-link branch, decode once with `decodeURIComponent`, reject malformed or unsafe targets, and look up the resulting ID exactly. `+` is a literal plus at this stage. Let the review route encode the selected ID as a `document_id` query parameter. Exercise IDs with spaces, Unicode, and literal `+` or `%`, not just plain ASCII paths.
- Assert no stored-file requests while the inline attachment buttons are visible and no preview is open. Assert that only the selected file ID is requested before and after dismissal. Check IDs rather than request counts. Exercise the viewer's **Close** button separately from browser Back: Back can pass even when Close selects the primary document instead of returning to the draft.
- A receipt from a permissive browser stub proves transport, not native compatibility. Use the Draft 2020-12 response schemas included in the Adaptive5 review fixtures to validate the entire payload before returning a receipt. After reopening a review, verify that file sharing starts off. Select two files, deselect one, and wait for acceptance before asserting the exact settings sent: the deselected file's setting must be absent, not just unchecked in the UI.
- For destination-specific drafts, leave text and a file selection unsent for one recipient, then send to another. After acceptance, check that the answered request disappears from Drafts and that neither the successor editor nor its accepted payload inherits the old text or file selection.
- The planning interview fallback tests abort the Vite dev request for `PlanningInterview.tsx`. Run them with `playwright.planning.config.ts`; `vite preview` serves a hashed JavaScript chunk, so that interceptor never triggers. To test the same failure against a production build, intercept the emitted interview chunk instead.
- In browser tests for inline reviews, assert the exact title in the Thread message subject and the rendered document or prompt separately within the same message. The embedded reader does not repeat the title as a heading. For unchanged-refresh checks, compare the subject and reader positions before and after the refresh.
- Check the full composer action row in the desktop inline and mobile full-screen layouts, including draft-only actions such as **Discard draft**. The **New message** editor icons fit at 390 CSS px but wrapped at 320 CSS px; the [composer](../web/app/tests/new-goal-composer.spec.ts) and [review reply](../web/app/tests/review-v2-usability.spec.ts) regressions check placement at both widths. Inspect narrow screenshots for split labels: aligned button bounds do not prove the text inside fits.
- For speaker attribution, test a request whose sender differs from the job cell. Assert the pending header, submit a reply, then reload and assert the recorded request and receipt actor separately. The [Adaptive5 regression](../web/app/tests/adaptive5.spec.ts) covers both paths: the live input form and the saved conversation entry.

## Testing Cell Config through the shipping server

- Run the [Cell Config browser regression](../web/app/playwright.cell-config.config.ts) against the built `cortex serve` command and a separate disposable SQLite JobDB HTTP server. A fixture that replaces the Cortex handler can pass while the shipping command still rejects the browser request. Open the tab, save and reload an override, then restore inheritance and verify the tenant default is unchanged.

## Testing cell secret authorization

- Exercise inventory-only and edit-only callers against the real JobDB handler with fixture grants. A successful list must not imply write access, and a denied list must not prevent an authorized create-if-absent. `TestCellSecretOverridesSQLiteHTTP` covers both cases.
- Send an otherwise authorized request with an `X-JobDB-Lease-Token` header and assert Cortex rejects it without contacting JobDB. Cortex's caller transport forwards `Authorization` but drops the lease header, so a JobDB-only test cannot verify this boundary.

## Testing tenant secret inventory

- Test a stored name with no hook or Git reference, an empty store, and a server without the list route. `TestTenantSecretInventorySnapshot` uses the actual SQLite development and generic JobDB handlers to distinguish those cases. An empty inventory returns `secretNames: []` and must suppress both the warning and fallback references; an unavailable inventory omits `secretNames`.
- To verify successful listing with the default startup command, run the built Cortex against JobDB's loopback SQLite development listener. The production Admin Playwright fixture uses the generic JobDB handler, so it exercises fallback, not successful tenant listing.

## Testing cell secret edits

- Use a real clipboard paste in [browser tests](../web/app/tests-local/cell-secrets-http.spec.ts): a single-line password field can normalize line breaks before the change handler sees them. For a rejected paste, assert the draft is unchanged and pressing Enter sends no write. For an accepted paste, check the exact submitted value, including surrounding spaces and Unicode.
- Valid UTF-8 can still contain a JSON escape for an unpaired surrogate. Go's `encoding/json` silently decodes it as U+FFFD. In `TestCellSecretOverridesSQLiteHTTP`, send raw JSON and check that rejection makes no upstream call and leaves storage unchanged. Verify that paired escapes, literal U+FFFD, and line breaks round-trip unchanged.
- A full reload discards drafts even if in-app navigation is broken. Leave a draft open and switch cells without reloading. Check that a document marker survives, the inventory request targets the new cell, and a newly opened editor is blank.
- A blank write-only input can accidentally submit an empty override. In the browser, leave the Add or Replace value untouched and check that Save is disabled, Enter sends no write, and the inventory and revision are unchanged. Separately verify that the API accepts and stores an explicitly submitted empty string.

## Testing compact cell tab navigation

- A tab can be locatable but not pointer-clickable when the row overflows. At a narrow viewport, navigate from the last tab to earlier tabs with ordinary clicks, not deep links or forced clicks. The [Admin browser test](../web/app/tests/admin.spec.ts) exercises Hook permissions → Config → Hook permissions → Secrets at 390 px and 1440 px.

## Testing responsive layout after native zoom

- Wait for the control in the new layout before choosing how to interact. Chromium can report the zoomed viewport before Cortex renders compact navigation. In the [composer zoom test](../web/app/tests/new-goal-composer.spec.ts), wait for **Open navigation** before opening the composer; a one-time visibility check can skip the drawer and leave **New message** hidden.

## Testing cell archive and restore

- A reachable restore route does not prove the backing runtime can restore a cell. [TestRemoteCellLifecycle](../server/internal/cortex/cell_lifecycle_test.go) keeps the route mounted while swapping in a runtime without restore support, then checks for `501 cell_restore_unsupported` and an unchanged revision.
- To test browser authorization, give the browser a session and let the fixture proxy attach the caller's JobDB credential. Injecting `Authorization` from Playwright would bypass that handoff. The [lifecycle browser test](../web/app/tests-local/cell-lifecycle-http.spec.ts) checks that browser requests carry no `Authorization` header, that a display cookie alone cannot archive, and that a viewer cannot archive or restore the same cell an editor can.
