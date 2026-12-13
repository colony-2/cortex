# Cortex Shared Web Package

`@colony2/shared` contains the small browser-facing API client, shared types,
auth helpers, URL helpers, and input activity SSE context used by the Cortex
React app.

This package should stay independent of the retired OpenAPI-generated client
and the removed UI packages. Keep API calls aligned with the Go Cortex server:

- `/api/projects` (paginated GET and idempotent create POST)
- `/api/projects/:projectId` (GET catalog metadata)
- `/api/projects/:projectId/cells` (paginated GET and create POST)
- `/api/projects/:projectId/cells/:cellId`
- `/api/projects/:projectId/jobs`
- `/api/projects/:projectId/jobs/:jobId`
- `/api/projects/:projectId/user-inputs/...`
- `/api/projects/:projectId/admin` and `/admin/:kind` (tenant and cell settings;
  use `cellId` and `panel=configs` or `panel=git` for layered reads)

`projectId` values are immutable JobDB project IDs (retained as tenant keys for scoped resources).

## Commands

Run commands from `/src`:

```bash
pnpm --filter @colony2/shared typecheck
pnpm --filter @colony2/shared test
pnpm --filter @colony2/shared build
```

The build script cleans `dist`, emits TypeScript declarations with `tsc`, then
builds the JS bundle with Vite.
