# Cortex Web App

This package is the React UI for Cortex. It is intentionally scoped to the
new decomponentized model:

- project IDs in routes scope JobDB resources; the connection URL does not select a project
- jobs are the primary work item
- cells are tenant-scoped JobDB registry records with stable generated IDs
- pending inputs are job input requests

Do not reintroduce removed legacy work-item screens, recipe management screens,
legacy project editing/admin pages, retired graph traversal screens, old task-runner commands, or
the retired auxiliary UI packages.

Tenant administration is available under Admin for hook policies, configuration,
Git profiles, and write-only secrets. Cell tabs expose ordinary configuration and
Git profile overrides by cell ID, as well as the existing hook policy view.
Never fetch or display stored secret values.

## Commands

Run commands from `/src`:

```bash
pnpm --filter @colony2/app dev
pnpm --filter @colony2/app typecheck
pnpm --filter @colony2/app test
pnpm --filter @colony2/app build
```

The production build is bundled into the Go `cortex` executable by the root
`Makefile`.

## Routing

The project ID comes from the URL. `/` redirects to `/project/c2/`. A project
root opens its Inbox (`/project/:projectId/jobs?inbox=reviews`) by default,
as does the Cortex logo in the project header. The header looks up display
metadata independently and links to `/projects` to browse or create a project.
A missing catalog must not prevent scoped resource requests.

Primary routes:

- `/projects`
- `/project/:projectId/`
- `/project/:projectId/jobs`
- `/project/:projectId/jobs/:jobId` (short `/:projectId/jobs/:jobId` and legacy `/project/:projectId/jobs/:jobId/story` redirect here)
- `/project/:projectId/jobs?inbox=reviews`
- `/project/:projectId/cells`
- `/project/:projectId/cells/:cellId`
- `/project/:projectId/admin`

Use `@colony2/shared` for API calls and input activity state.

The current-model job execution tree (with selected-job cancellation) is permitted at `/project/:projectId/jobs/:jobId/tree`. Runtime parentage defines its edges.

## Review compatibility

- Resolve summary document links only against the active review's exact document IDs. Use the review viewer route; never use a decoded Markdown target as a navigation or fetch URL.
- When changing a renderer for issued `review/v2` forms, keep the producer's declared action and test offline with retained fixtures. Stub stored-file reads, and validate the actual submission against the fixture's saved `response_schema` rather than accepting any JSON payload.

See [review decisions](../../memory/decisions.md) and [testing lessons](../../memory/lessons.md).
