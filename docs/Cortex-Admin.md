# Cortex administration

Open **Admin** in the navigation for the selected tenant. Tabs are addressable at
`/project/{tenant}/admin?tab=hooks|configs|git|secrets` and work with browser history.
Cell detail pages have the same tabs alongside Overview.

- **Hook permissions:** list effective per-hook entries, add or edit permissions using
  secret-access rows, job-submission and cell-creation controls, and per-grant
  trust conditions, clear grants, or remove entries. Cell overrides replace the tenant
  entry for that hook. Clear permissions writes an explicit empty policy; Use
  tenant default removes the cell override. Policies are bound to the cell's
  registry repository, matching c2j. Source trust is validated by c2j.
- **Configs:** tenant-wide named JSON values. Reserved c2j policy/profile documents
  have dedicated editors and cannot be overwritten here. `git-profile-ro` and
  `git-profile-rw` select Git defaults; a JSON null disables the corresponding
  fallback. These are non-secret configuration values.
- **Git:** tenant-wide profiles with forms for repository destinations, URL rewrites,
  usernames, and credential secret names. Lists show routing and credential
  references without exposing the storage format. Credential values stay in
  the secret store; local credential files are not accepted. Use Secrets to provision values. Conventional profile
  names `read` and `write` act as defaults unless Configs overrides them.
- **Secrets:** shows stored tenant names when inventory is available. If inventory
  cannot be loaded, Cortex warns and shows references from valid hook policies
  and Git profiles where available. Invalid settings do not block the inventory.
  Set/replace a value or remove a known name from JobDB's
  writable secret store. Existing values are never read, and external providers
  are managed separately. A cell's Secrets tab lists only explicit overrides,
  using JobDB's separate authorization for cell secret administration.

Config and policy writes use the revision loaded by the editor and
reject stale updates. On conflict, close the editor, refresh, and review the latest
value before editing again. Tenant secret writes do not use revisions; cell secret
replacements and removals require the override's current revision.

Use `GET /api/projects/{tenant}/admin?panel=secrets` for tenant inventory. The
unfiltered `GET /api/projects/{tenant}/admin` returns references, not stored
secret names. Cell override inventory uses the separate
`GET /api/projects/{tenant}/cells/{cellId}/secret-overrides` route.

For `POST /api/projects/{tenant}/admin/{hooks|configs|git|secrets}`, a mutation
carries `name`, `operation`, optional `value`, and (except for secrets) the
required `revision`. Cell hook/config/Git requests resolve the `cellId` query
parameter through the tenant registry. Reads never resolve
secret references. The [historical API request](C2J-Secret-Administration-API-Feature-Request.md)
describes the earlier baseline and a proposed portable provider inventory.

## Tenant secret listing

Cortex automatically tries the configured JobDB names-only route for the
requested project, including when started with `cortex serve`. No feature flag
or extra Cortex configuration is needed. The bundled JobDB development
listener exposes this route on a loopback bind.

When inventory is unavailable, Cortex warns and falls back to valid
references. A successful empty inventory does not show a warning. Lease
requests do not use the trusted inventory route. Cell listing and secret
writes are unchanged.

JobDB names outside Cortex's tenant write format (for example, `bot.token`)
remain visible, but Cortex marks those rows read-only and offers no Replace or
Remove action for them.

See [the Cortex Admin trust boundary](Cortex-Admin-Authorization.md) for
deployment limits and the separate authorization follow-up.
