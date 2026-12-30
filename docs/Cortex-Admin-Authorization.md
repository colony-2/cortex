# Cortex Admin authorization

Standalone Cortex relies on the deployment to control access to tenant Admin.
It uses the configured JobDB connection for tenant Admin operations and does
not establish the browser caller's identity or project permissions. A project
ID in the URL scopes the operation; it does not authorize it. JobDB's separate
caller-authorized cell secret API is unchanged.

Keep the JobDB development listener private. Its tenant inventory route
returns stored names only, but those names can be sensitive even without
values. A loopback bind prevents direct network access to JobDB, not indirect
access through Cortex. Restrict Cortex Admin ingress to trusted callers. If
callers have different project permissions, enforce them at ingress for every
Admin request; don't rely on standalone Cortex to distinguish those callers.

## Separate architectural follow-up

Define a consistent caller identity, project permission model, and enforcement
point for all Cortex administrative reads and writes. Review existing JobDB
permission checks as part of that design, rather than introducing a separate
authorization system for tenant inventory alone.
