# Adaptive5 native form fixtures

These synthetic forms and their response schemas came with the Cortex integration request for Recipes `a1ddbeb701e339f4055a2380592011a84f1dc6b0`. The Playwright fixture serves their stored-document keys and validates each response against the original schema before returning a receipt. The fixture models the recipe's next review and child launch; it does not start a live cross-cell job.

The [Display receipts form](display-receipts/review-form.json) and its Markdown
stubs came from the speaker-attribution report. This case uses the unified
thread snapshot and retains the original document keys without contacting that job.

Run `pnpm --filter @colony2/app exec playwright test -c playwright.planning.config.ts adaptive5.spec.ts`. Set `CORTEX_ADAPTIVE5_CAPTURE` to save screenshots.
