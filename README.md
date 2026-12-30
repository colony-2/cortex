# Cortex

Cortex is a web interface for [c2j](https://github.com/colony-2/c2j) recipe jobs.
Submit and inspect jobs, read execution stories and artifacts, restart jobs, and
respond to human input requests. The `cortex` command serves the Go API and the
embedded React UI from one executable.

Cortex connects to a remote [JobDB](https://github.com/colony-2/jobdb) server.
Run c2j workers separately against the same JobDB. Projects in the UI are JobDB
tenants; cells are durable named records in JobDB, with generated IDs and repository locators.

## Recovering a job and navigating goals

You can submit **Continue this goal** while the source is running or its details
are unavailable. The restart service decides whether to accept the request. Restarting
does not cancel the source and may create another live attempt in the same goal.
**Start a new goal** also preserves the source and its siblings. Restart errors stay
beside the retained boundary and patch.

**Cancel source** opens the existing confirmation for that exact job; cancellation
never starts a restart or cancels a sibling. **Refresh source** updates its displayed
details. Cancellation remains pending until exact job detail reports archived storage
or completed scheduler state. You can submit a restart while cancellation remains
pending, once the cancellation request itself has finished. Cancellation success and
restart failure are reported separately; diagnostic text never establishes goal closure.

When a job's **Lease timeline** shows **Crash concern**, workers repeatedly lost
its lease and automatic execution is paused. Resolve the worker issue, then use
**Clear crash concern** and confirm the selected tenant and job. Cortex reports
success with a toast and refreshes current status. Clearing keeps the same job
and its history; existing waits and scheduling conditions still apply. Restart
is a separate action that creates a new attempt. Clearing requires a JobDB server
that supports the operation and permits operator access. If the status refresh
fails after success, **Refresh status** repeats only the read.

**Retry saved request** resends the saved ID, boundary, goal mode and patch unchanged,
including after reload or a lost response. It needs no new completion, open-goal or
sibling-absence check. Current authority and request validation still apply. Refresh
and cancellation preserve the saved identity; deliberately submitting a changed
boundary, patch or goal mode creates a new request. The saved request preview is
independent of the current editor.

Current-goal links and **Other attempts** follow successful exact detail's primary
goal. Remembered navigation is only a return destination. Old extra-goal fields can
remain in raw history but create no live membership. Old goal URLs stay literal:
**No retained jobs for this goal** means a successful exhausted read, without proving
closure or deletion. Empty pages with continuation and unavailable reads remain
distinct. Historical attempts, recorded parent/child links and settled result identities
remain separate; a missing exact job never selects a neighbor.

## Copying job IDs

The copy icon beside a goal title copies that attempt's job ID. On remote HTTP
pages, browsers may omit the modern clipboard API even though it works on
localhost or HTTPS. Cortex then tries a compatibility copy during the click.
HTTPS remains the preferred setup for remote access.

If the browser refuses modern copying, use **Copy another way**. If copying is
still blocked, focus the labeled Job ID field and press ⌘C on macOS or Ctrl+C on
other platforms. The field contains the complete ID. No browser security setting
change is required. [Job ID copy verification](docs/testing/job-id-copy.md) describes the
Playwright Chromium acceptance checks and their clipboard evidence.

## Goal list filters and search

The Status column's filter matches the badges shown for jobs, including Succeeded,
Failed (application/system), Timed out, and Cancellation requested. Multiple
selections match any selected status. All statuses start checked; uncheck individual
items or use Select all / Select none, then Apply. Selecting none shows no jobs.
Finished (outcome unavailable) matches
completed jobs with no stored outcome; retrying jobs retain their scheduling
status even if a previous attempt failed. The Cell column uses the same checkbox
controls, with all cells selected initially. Choices come from the JobDB registry,
including cells with no jobs and retired cells for historical inspection. Cell and
status filters run on the backend before pagination. URLs store stable cell IDs;
renames preserve selections and refresh displayed names. Missing required cell
fields produce a protocol error rather than an inferred identity.

A job with execution requirements shows one muted line below its goal title, for
example `req: macOS-26-arm 4c/8g [docker, network]`. `c` means CPU cores and `g`
means GiB; other memory units remain explicit (`512MiB`, `8GB`). Empty requirements
add no line. Long lines use an ellipsis; open the line to see the full values in
**Env**, after Input artifacts on the exact job's detail page. Env also lists
packages, Python, storage and legacy environment values, with source information,
diagnostics and exact data in **Details**. Running and finished jobs can display
stored requirements; these do not describe live demand or actual allocation.

The **Inbox / All jobs** selector controls visibility independently of execution
status. Inbox is the default and includes finished jobs until they are archived.
**Archive selected** removes jobs from the inbox and cancels unfinished work;
history and artifacts remain available through All jobs and goal overview.
Archiving from a job story returns to its Goals list with an “Archived 1 job”
confirmation, preserving the saved list view and filters after success.
Restoring jobs to the inbox is not currently supported. The selected view stays
in the URL; switching views clears pagination and selected jobs.

Search available titles and full prompts at the right of the Cancel/Archive row,
including text beyond the shortened row label and text from other loaded attempts.
Both Goals and Reviews split
search on whitespace and require every term, in any order, within one field of
one loaded attempt. Matching ignores case and includes partial words: `foo bar`
matches `food that i had at the bar`. Click the Goal, Status, Cell, or
Submitted column header to sort ascending or descending; click again to restore
the original order. Each new sort keeps the preceding row order for equal values,
so Submitted descending then Cell ascending keeps newer goals first within each cell.
Only the latest column remains active. Search and sorting run in the browser on the current page.
Search, sorting, and filters persist in the URL when opening a goal and returning.

The jobs API accepts repeated `displayStatus` parameters for these states, for
example `?displayStatus=READY&displayStatus=failed_app`. The existing `status`
parameter still filters raw scheduling states; the two parameters cannot be
combined. Display filtering scans compact JobDB pages without loading job
details. Each request scans at most 20 backend pages, so a sparse or empty result
can still have a `next_page_token`; use **Next jobs** to continue.
Repeated `cellNames` parameters (for example `?cellNames=alpha&cellNames=beta`)
match jobs owned by either named cell before pagination. Repository selectors and
the old `cell` query parameter are no longer accepted.
`includeHidden=true` includes jobs archived from the inbox; omitted or `false`
keeps the inbox view. It composes with status, cell and goal filters before
pagination. Goal overview includes archived attempts.

## Review document previews

Reviews support Markdown, unified and side-by-side patches, raster images, JSON,
JSONL, logs and source files. Source views provide line numbers, search and wrapping.
JSON formatting preserves large numbers and duplicate keys. HTML/HTM pages and
standalone SVG diagrams open as static rendered previews, with Rendered / Source
controls and searchable original source. HTML uses an opaque-origin sandbox with a
restrictive content policy; SVG uses an isolated image with fit and zoom. Scripts,
navigation, forms, embedded documents and external/relative dependencies are
disabled. Only validated, bounded embedded raster data images are supported in HTML and SVG.
HTML styles use a conservative layout and typography subset; CSS resources, custom
properties, substitutions, quoted values and advanced selectors are omitted. SVG
filters and excessive references fall back to source with an explanation, as do
invalid SVG, incomplete inputs and unavailable rendering. Markdown links can open
HTML/SVG artifacts; SVG Markdown image embedding remains unsupported. Archives
remain downloads. Unknown binary files have a hex preview.

Previews are read-only and bounded. Text loads up to 2 MiB; structured previews
require complete inputs within 1 MiB and 20,000 lines. Raster previews allow up to
16 MiB and 32 megapixels. Banners identify limited previews, and Download always
returns the complete original bytes. Markdown images load only from unambiguous
attachments in the current review.

On the review page, opening another document adds a browser history entry.
Back/Forward revisits documents while keeping unfinished responses and chosen
uploads in the mounted review. Copying the URL includes `request_id` and
`document_id`, so another authorized reader can open the same current document.
Legacy links select the starting document. Missing attachments show a warning and
fall back to that document; links to a superseded review require **Open current
review** before showing its documents or response form. Reloading or leaving the
review keeps the existing draft behavior.

## Phones and new goals

Phone reviews show previews inline in the **Selected document** region. **Read**
scrolls to the selected preview; document selection and Markdown artifact links
switch its contents. Rendered/Source, source search, SVG fit/zoom and original
Download remain available there. Continue down the same page to the response and
review decisions with your draft preserved. Request details, goal context and
instructions remain available through disclosures. Story artifacts keep their reader.

Below 768px, navigation opens from **Open navigation**, and goals, attempts, and
cells use cards. Goal cards start with a two-line prompt, status, cell, and attempt
count; expand a card for submission time, related links, and inspection.
**Filters and sorting** reveals search and the existing controls. The phone
filter dialogs retain Select all / Select none / Apply;
search and sorting keep the same current-page and URL behavior as the desktop list.
Story and details stack vertically, with a **View selected details** jump link.

**New goal** selects an active registered cell. A single cell filter seeds the
picker, and the selected ID is resolved to its current name before submission.
Existing-cell submission uses the registry repository. **New cell** mode requires
an explicit name and repository. It registers the cell first, then submits the goal.
If submission fails, the cell remains registered. JobDB assigns the job ID.

## Cells and creation

The Cells page lists active cells by default, with **Archived** and **All states** filters,
exact-name/alias lookup, and pagination. **Create cell** requires a name and
repository, with optional description and JSON metadata. It registers a cell
without submitting work; creating or publishing its Git repository is separate.
Hosted repository locators, HTTPS URLs, and supported SSH forms are normalized by
JobDB. Local filesystem paths cannot serve as cell identity.

A cell's detail page shows its current name, repository, state, aliases and metadata.
**Goals for this cell** opens the goals list filtered by its stable ID;
**New goal in this cell** preselects it for submission. Archived cells remain
inspectable but cannot receive new jobs. `root` is an ordinary cell name with no
special designation or creation restrictions.

**Archive** and **Unarchive** ask for confirmation and act on the selected
cell's displayed revision. Unarchive restores the same cell ID. Archived cells
are omitted from the sidebar and New Message but remain readable by direct link
and in job history. A busy cell cannot be archived. If a write outcome is
unclear, refresh and inspect the current state before confirming another write.

### Deploying Archive and Unarchive

The actions are shown by default. Cortex enables them when the configured
JobDB deployment is verified; there is no separate feature switch. On a
disposable project, verify that the exact deployed endpoint and backend can
archive and restore the same ID, reject busy archives, and enforce project-write
admission and operation grants. Have deployment automation mount a read-only
JSON record and point `CORTEX_JOBDB_CAPABILITIES_FILE` (or
`--jobdb-capabilities-file`) at it:

```json
{"origin":"https://jobdb.example.com","cellLifecycle":"verified"}
```

Set `origin` to the exact scheme and host (including any port) of `--jobdb`.
Cortex reads the file at startup. Remove the record and restart Cortex before
changing the backend or routing, even behind the same origin; reverify before
mounting a replacement and restarting. Missing, invalid or mismatched evidence
leaves the controls visible but unavailable. A route or a local fixture alone
does not prove deployed support.

Serve the Cortex UI and API behind an existing trusted, same-origin sign-in
proxy, with no direct access to the Cortex listener. For the Archive and
Unarchive POST routes, configure the proxy to verify the signed-in session and
request origin, discard client-supplied authorization, lease and identity
headers, and inject exactly one `Authorization` credential that JobDB accepts
for that caller. If there is no verified session or per-caller credential,
deny the write. Cortex forwards that credential only to the configured JobDB
origin, without redirects; JobDB enforces project and operation permissions.
The browser does not handle JobDB credentials, and neither the display email
cookie nor a service or lease token is a substitute. Verify this path with a
signed-in caller before declaring the deployment ready.

Job rows display current cell names while retaining each job's submitted repository
snapshot. Changing a registry repo does not change historical source links.

This release requires compatible JobDB/c2j workers and fresh execution stores.
Old jobs, pagination cursors and saved execution selections are unsupported; deploy
the server and bundled UI together. See the
[cell upgrade plan](docs/Cortex-Cell-Registry-Upgrade-Plan.md) for cutover details.
Authentication and user-specific permissions are outside this migration.

## Chapter downloads

On a job's story page, **Download chapters** saves a JSON inspection export of
all persisted chapters for that job, including retained attempts and artifact
descriptors. Running jobs export the records currently available. Child jobs
and artifact file contents are excluded; individual artifacts can still be
downloaded from the story. This export is not an import or restore format.

## Document reviews

The **Reviews** navigation item lists pending document reviews and ordinary input
requests together. Filter by cells from the loaded queue, search stored titles,
prompts or job IDs, and sort by request time, title or cell. Missing request times
stay last in either direction. Search and controls use loaded data without extra
requests; unavailable historical metadata and document contents are not searched.
The visible/total count reflects filters; the navigation badge counts the full queue.
Controls persist in the URL through reload, opening a request and returning or
responding. Reset restores all cells, blank search and oldest first. On phones,
expand **Filters and sorting** to use the controls.

A waiting job’s Conversation tab shows the review title, instructions, and document
count for both `kind: review` and `review/v2` requests. **Open review** goes directly
to its review page. Ordinary input requests use **Open form** and open inline in
the story.

Open a review to switch between its documents, view Markdown rendered or as its
exact source, and answer the recipe's questions. Original documents are read only;
file-upload questions attach separate response documents (one file per question,
32 MiB total HTTP request limit). Other document formats can be downloaded.

Responses use c2j's request identity, validation, and receipts. A job's story links
to its review. Completed reviews leave the pending list; historical review lookup
is not available yet. See the [recipe author guide](GUIDE-Review-Recipe-Authors.md)
and [c2j API follow-up requirements](docs/C2J-Review-API-Requirements.md).

## Install and run

Releases provide Linux and macOS binaries for x86_64 and ARM64. Install through
npm (Node.js 14 or newer and `tar` required):

```sh
npm install -g @colony2/cortex
cortex version
cortex --jobdb http://127.0.0.1:9047 --working-dir /path/to/cell
```

The npm installer downloads the matching binary from
[GitHub Releases](https://github.com/colony-2/cortex/releases) and verifies its
SHA-256 checksum. You can also download and extract an archive directly; those
binaries do not require Node.js. Each archive contains the built web UI inside
the executable.

Open `http://localhost:8080`. The working directory should be a Git checkout
with a c2j cell configuration; see the
[minimal fixture](web/app/tests/fixtures/cell/.c2/config.yaml).

| Option | Environment variable | Default |
| --- | --- | --- |
| `--addr` | `CORTEX_ADDR` | `:8080` |
| `--pulse-url` | `CORTEX_PULSE_URL` | `http://localhost:8080` |
| `--jobdb` | `C2J_JOBDB` | `jobdb` from `.c2/config.yaml` |
| `--working-dir` | `CORTEX_WORKING_DIR` | Current directory |
| `--cors-origins` | `CORTEX_CORS_ORIGINS` | Empty; comma-separated origins |

Cortex uses Cobra, like c2j: long flags use `--` (`--jobdb`, `--addr`) and
short flags use `-` (`-h` for help). `cortex serve` explicitly starts the server;
`cortex` with the same flags is equivalent. Use `cortex version` or
`cortex --version` to identify the release. Source builds report `dev`.

When starting Cortex, point it at the JobDB server without a tenant suffix:

```sh
cortex serve --jobdb http://localhost:9047
C2J_JOBDB=http://localhost:9047 cortex
```

Resolution follows `--jobdb`, then `C2J_JOBDB`, then the nearest ancestor
`.c2/config.yaml`. Cortex calls c2j's `pkg/config.LoadProjectConfig` and
`ProjectConfig.JobDBURI` directly, including support for command-valued settings:

```yaml
jobdb: http://localhost:9047/c2 # use a tenant suffix when this file is shared with c2j
# Alternatively:
# jobdb:
#   command: your-command-that-prints-a-jobdb-uri
```

If your project still uses `.c2j/config.yaml`, move it to `.c2/config.yaml`;
c2j no longer discovers configuration in the old directory.

Run `cortex` from that cell or a subdirectory, or select the configuration directory
with `--working-dir`. Cortex requires a remote HTTP(S) JobDB server; `embed:///`
is not supported.

`--jobdb-url` remains a deprecated alias. Legacy `JOBDB_URL` is used only when
neither a connection flag nor `C2J_JOBDB` is set, before consulting the config.
Cortex accepts one legacy tenant suffix with a warning; the suffix, `--tenant-id`,
and `CORTEX_TENANT_ID` do not select the browser project. These Cortex changes do
not change c2j's tenant-scoped connection settings.

`/` redirects to `/project/c2/`, the default project's All jobs inbox. Existing
scoped links keep their IDs. Replace root bookmarks such as `/?tenantId=42`
with `/project/42/`. **Switch project** opens the catalog; creating a project
opens the new, permanent ID assigned by JobDB.

Share a job thread as `/project/<projectId>/jobs/<jobId>`. Short
`/<projectId>/jobs/<jobId>` links and legacy links ending in `/story` redirect
to the same thread, keeping any query parameters and fragment.

Cortex uses the existing JobDB connection for the catalog, without adding
credentials, a separate URL, or an enable flag. The JobDB host decides whether
to allow catalog operations. Cortex's email cookie is not authentication and
is not forwarded to JobDB. A denied request is distinct from an unavailable
catalog; neither blocks Cortex startup or changes the ID used for scoped requests.

Before adopting the catalog on a deployment that does not already have it,
inventory the project IDs in the database and in external stores and links.
Check that the target JobDB installer preserves every ID unchanged: `c2` is
supported, but the historical Cortex default `1` is not supported by the
pinned catalog. Stop the rollout if an ID cannot be preserved. Cortex does not
install the catalog, seed projects, or remap IDs.

### Cell configuration

The cell's **Config** and **Git profiles** tabs show the tenant default, the
cell override, and the effective value. An override replaces the entire value,
even when it is `null`. **Use tenant default** removes the override, not the
tenant setting. Git profile references can name credentials; these views do
not retrieve credential values. Disabling a Git default also disables its
conventional `read` or `write` fallback.

The standard `cortex serve` path lets JobDB decide whether to allow Cell Config
reads and edits for the selected project. No separate browser credential is
needed if JobDB already admits the request. Cortex forwards a caller
`Authorization` credential when present, only to the configured JobDB origin;
it does not forward job lease credentials, follow redirects, or retry a denial
with other credentials. The Cortex email cookie does not grant access. Git
profiles still require a caller `Authorization` credential accepted by JobDB.

The cell’s **Secrets** tab lists only explicit overrides and never shows stored
values. Add, replace, or remove an override without changing tenant Secrets or
other cells. Removing an override returns the cell to normal secret resolution.
JobDB independently authorizes inventory and edits for the project. The browser
uses the ordinary Cortex API path: requests must arrive with a caller
`Authorization` credential accepted by JobDB. The Cortex email cookie, Config
permissions, and job lease credentials do not grant access. The panel does not
collect or store authorization credentials.
The masked browser editor requires a nonempty, single-line value for Add and
Replace. It rejects multiline pastes instead of altering them. The cell override
API still accepts intentional empty values and line breaks.

For tenant **Admin → Secrets**, see [tenant secret listing](docs/Cortex-Admin.md#tenant-secret-listing).

Use **Job settings** in New Message to override ordinary JSON configuration for
one job. Workers resolve the job value before the owning cell and then the
tenant. Explicit `null` overrides an inherited value. Hook grants, Git default
selectors, and reserved control keys or references are not accepted here.
Remote sends with overrides use the caller's JobDB credential for cell lookup
and submission. Sends without overrides use the existing submission path.

### Job results

When a job finishes, its **Thread** shows the final Markdown answer, including
copyable code blocks. Recipes can return `result/v1` to choose which exported
documents appear below the answer and in what order. Older outcomes can use a
top-level `summary` and keep their existing returned documents. A result is
read-only; it doesn't open a review or ask for a reply.

### Job labels

Threads and Reviews show labels beside the job status, using the existing JobDB
job summaries. Confirmed-empty jobs show no chips or placeholder in the lists.
“Labels unavailable” means the server could not verify the projection, including
when JobDB omits extended metadata. Cortex does not infer a label version from
an omitted projection.

In the individual job header, use **+** to add a label and **×** on its chip to
remove it. By default, anyone who can open an eligible, visible job can change
its labels, including viewers who aren't signed in. To keep labels read-only
when upgrading, start Cortex with `--read-only-job-labels`. Host integrations
can also set `Config.AuthorizeJobLabelEdit` to authorize requests for the exact
tenant and job; the read-only setting overrides it. The display email cookie
is not authentication. JobDB still authorizes the underlying reads and writes.
After a conflicting or unconfirmed write, the thread reads the recorded labels
again; it never automatically resends the edit.

### Pulse runners

Cortex reads Pulse at `http://localhost:8080` by default. To run Cortex alongside Pulse on the same host, use a separate Cortex port, for example `cortex serve --addr :8081`. To reach a different controller, set `CORTEX_PULSE_URL` or pass `--pulse-url`. The Runners section exposes the connected controller’s fleet diagnostics and retained launch logs to Cortex users.

The Runners overview shows each configured provider’s health, active instance count, and advertised execution bases with their supported capabilities. Each card indicates whether the catalog is complete, partial, or unavailable. Open a provider to see its health snapshot, including implementation, version, generation, restarts, and the last reported failure. Older Pulse controllers fall back to public provider configuration and health. The instances table opens on active compute. **All launches** also includes retained JobDB lease acquisitions in the selected tenant. A lease worker ID links to the corresponding launch. When an instance has disappeared, Cortex checks the configured providers for retained output. The log preview opens with up to 10 KiB and the download streams the available raw bytes in order.

### Reviewing saved changes

The Review v2 reader opens on Documents beside the catalog and discussion.
Changes reads the saved cumulative diff for the selected review occurrence, from
its active workspace's recorded base to its head. It shows repository and compact base/head labels,
Unified and Side by side layouts, Source, file navigation and Download saved diff.
Refresh changes and Retry read that same occurrence; tabs and refresh preserve review
drafts, attachments, settings and document display state.

An unchanged task can reuse an earlier saved patch when its recorded comparison
and exact incoming snapshot prove the original source. The download retains that
producer's identity; the patch does not need to appear in the review's documents.

This is saved code, not a live checkout or a statement that anyone approved it.
Empty comparisons and missing evidence have different messages. Binary notices
explain that their contents were not included. Text previews stop at 2 MiB; the
download opens the exact original saved artifact even when a preview is shortened.
No history reconstruction, Git invocation, base fetching or repository policy is
needed. Old records without a provable saved comparison remain unavailable.

`GET /api/projects/{tenant}/jobs/{job}/workspace-diff` returns `metadata`, `patch`,
`preview_complete` and, when a saved file exists, `download_url`. Optional query
selectors are `task` or `scope` (exact native occurrence IDs), `attempt`, `workspace`
and `boundary=before|after`. IDs come from `c2j job log` and `c2j job story`.
Omitted boundary means after; omitted attempt uses the latest recorded attempt.
With a selected point, omitted workspace follows its recorded active workspace.
Without a point, it selects main. Every comparison remains cumulative to that
point. Duplicate, unknown and conflicting selectors fail with HTTP 400.
Unavailable comparisons return explicit metadata with HTTP 200; operational
failures remain errors. The review UI uses `GET /api/projects/{tenant}/jobs/{job}/review-workspace-diff`
with a retained `entry_id`, or a `request_id` when it uniquely identifies a retained
occurrence. It uses the recorded form-generation result (`after`), or, only when
there was no separate generation, the first recorded collection wait (`before`).
Cortex checks that wait against the native collection's retained records across
attempts. If c2j's review locator omits the first wait (for instance, because its
frozen form is missing), Changes is unavailable rather than using a later wait.
It never uses the job-level latest comparison.

c2j's saved-diff API accepts native task/scope, attempt, boundary and workspace
selectors, not review IDs or arbitrary chapter ordinals. If those selectors
cannot name the retained occurrence precisely (for example, multiple waits for
the same attempt), or the recorded boundary lacks workspace evidence or saved
patch bytes, Changes is unavailable and offers no download. This does not make
previously inaccessible legacy reviews browsable.

Upgrade the server/web together with c2j's saved-diff reader. The old `/changes`
and `/changes/diff` routes return HTTP 410 with migration guidance; commit/range
selection is retired. CLI callers use `c2j job diff JOB`, optionally with
`--task`, `--scope`, `--attempt`, `--workspace`, `--boundary` and metadata-only
`--json`. `cortex.Config.Changes` remains for Go configuration compatibility but
is unused by saved-diff reads.

For recovery through unchanged tasks that omit legacy parent metadata, use c2j
revision `33bb99f65fce` or later. Rebuild and restart the API and embedded web UI,
then confirm the linked c2j commit in Version info. Check Changes, Refresh changes
and Download saved diff on the affected job after deployment; passing fixture tests
does not verify an existing deployment or establish that an old job has saved bytes.

### Restarting an exact job

Restart creates an independent job at the selected boundary without cancelling
the source. Direct callers to `POST /api/projects/{projectId}/jobs/{jobId}/restart`
must send `intent: "independent"`, a request ID, and one restart boundary. Do not
include a `goal` field, even as `null`. If the response is lost, retry the same
request ID with the same body. Cortex does not retry or convert saves made before
this contract; check All jobs for the result before confirming another restart.

Job lists no longer filter by `?goal=`. Old goal bookmarks do not choose a job:
open All jobs, then follow the link for the exact job you want.

## Build from source

Install Git, Make, Node.js 22 or newer, pnpm 10.0.0, and Go with automatic toolchain
downloads enabled. The Go wrapper selects the version in [`.go-version`](.go-version).

```sh
pnpm install --frozen-lockfile
bash scripts/go.sh -C server mod download
make build
./build/cortex --jobdb http://127.0.0.1:9047 --working-dir /path/to/cell
```

`make build` builds the web packages, copies their output into the Go embed
directory, and produces `build/cortex`. A plain `go build` does not build the UI.
Go dependencies are pinned in [`server/go.mod`](server/go.mod); no sibling
checkout is required.

## Development

Start the API and web dev server in separate terminals:

```sh
C2J_JOBDB=http://127.0.0.1:9047/c2 CORTEX_WORKING_DIR=/path/to/cell pnpm dev:api
pnpm dev:web
```

Open `http://localhost:3000`. Vite proxies `/api` to `http://127.0.0.1:8080`;
set `CORTEX_API_URL` to use another API address. Browser requests use the same
origin unless `VITE_CORTEX_API_BASE` is set at build time.

For UI development with in-memory jobs, replace the API command with:

```sh
pnpm dev:test-api --addr 127.0.0.1:8080 --working-dir web/app/tests/fixtures/cell
```

The test API does not execute recipes. Use remote JobDB and separate c2j workers
when you need job execution.

| Directory | Purpose |
| --- | --- |
| `server/cmd/cortex` | Production API and embedded UI |
| `server/cmd/api` | Development API using remote JobDB |
| `server/cmd/uitestserver` | In-memory test API and HTTP test JobDB; `--jobdb-only --sqlite` uses temporary SQLite storage |
| `server/internal/cortex` | Routes, tenant/cell mapping, and c2j integration |
| `server/internal/webdist` | Embedded production web assets |
| `web/app` | React application |
| `web/shared` | API client, types, identity, and input event state |
| `npm/cortex` | npm launcher and release binary installer |

## Test

```sh
pnpm test             # Go tests, type checks, web tests, build, browser tests
pnpm test:api         # Go tests, including remote JobDB integration
pnpm typecheck:web
pnpm test:web
pnpm test:e2e         # Browser tests against development and embedded production UI
pnpm --filter @colony2/app test:e2e --project=production recipe-input.spec.ts
pnpm --filter @colony2/app test:e2e --project=previous-worker recipe-input.spec.ts
node --test npm/cortex/test/*.test.cjs
```

Compatibility tests build the previous c2j worker (`b9d8dae96cb3`) with its
previous JobDB pin in a temporary module, leaving the application module graph
unchanged. The Go suite checks retained success, retry, hook and restart history.
The `previous-worker` browser project produces pending inputs with that worker,
then answers through Cortex and continues with the current worker. Both workers
are built automatically; `make test-worker previous-worker` builds them directly.

The shared c2 execution tools in [`.c2/config.yaml`](.c2/config.yaml) declare Go,
Bash, Make, Node.js, pnpm, Playwright, and FFmpeg. The
[build verify hook](.c2/recipes/hooks/build/verify.yaml) additionally declares
Linux-only Chromium with its Nix runtime libraries. Keeping Chromium out of the
shared defaults keeps those defaults portable across worker platforms.
Linux workers must also expose fonts through a usable
Fontconfig configuration; on minimal workers, set `FONTCONFIG_FILE` to a
configuration referencing the provisioned fonts and a writable cache directory.
Having font files in the Nix store alone does not configure font discovery.
The Linux hook's browser tests use Chromium and FFmpeg from
`PATH`, without downloading browsers or installing system packages.

Outside the Linux verify hook, either provide Chromium and FFmpeg on `PATH`, or
install Playwright's browser before running the tests:

```sh
PLAYWRIGHT_BROWSERS_PATH="${CORTEX_PLAYWRIGHT_BROWSERS_PATH:-$HOME/.cache/ms-playwright}" \
  pnpm --filter @colony2/app exec playwright install --with-deps chromium
```

Install full Chromium as well as its headless shell: the native 200% zoom test
loads a temporary extension in a fresh browser profile and verifies
`chrome.tabs.setZoom`/`getZoom`, layout dimensions, and device-pixel ratio. The
extension exists only during testing and is never bundled into the app.

The Nix Chromium package targets Linux workers; macOS developers can use the
Playwright installation command above.

The image-review recipes also require a full `ffmpeg` executable on `PATH`,
with PNG, JPEG, GIF, WebP, AVIF and BMP encoding support. Playwright's bundled
video recorder does not satisfy this requirement. CI installs the pinned
`imageio-ffmpeg==0.8.1` binary distribution for Linux x64/ARM64 and macOS ARM64
and checks all fixture encoders before running the suite. Local Nix workers
already declare full FFmpeg in `.c2/config.yaml`.

Setting `CORTEX_PLAYWRIGHT_BROWSERS_PATH` selects that Playwright installation
even when system browsers are on `PATH`, as in CI. Otherwise, system executables
are used only when both Chromium and FFmpeg are available; an incomplete pair
falls back to Playwright's browser cache.

The suite manages its own servers on ports 15173 and 18081–18083. It covers
submission, stories, tenants, cells, and input events. The production tests use
HTTP JobDB backed by temporary SQLite storage.

The recipe-input tests build the pinned c2j command and execute real Git-backed
recipes with single-question and multi-field input requests, plus document
reviews. The review test covers rendered/source Markdown, multiple documents,
stale and invalid responses, separate response attachments, and receipts. They submit jobs
through the browser, observe pending requests in a second tab over SSE, check
required fields and page reloads, submit answers while the worker is stopped,
and restart it to verify the exact recipe output and completed story. They also
cover cancellation from another client, rejected late answers, and consecutive
prompts in one job without reloading either tab. Each test has a separate tenant
and temporary Git repository; the fixture cell's Git URL
is mapped to that repository by a test-only Git transport shim in the worker's PATH. No API or EventSource
mocks are used in these tests. Worker logs and recipe outcomes are attached to
the Playwright report in `web/app/playwright-report`.

The timeout regression also runs against the real worker. It verifies that an
unanswered input expires, clears pending prompts in both browser tabs, and rejects
late submissions.

The Changes acceptance suite uses the embedded production UI and real saved
diff files recorded in native recipe jobs over HTTP/SQLite. Producing checkouts
are deleted before reads. It compares original downloads with independent Git
oracles, checks earlier and later review occurrences in a single job, exercises v2 and legacy reviews, refresh
races, missing/empty/large/binary states, phone and native 200% zoom, and keeps
review submissions and receipts working. Run it separately on port 18086:

```sh
pnpm --filter @colony2/app exec playwright test --config playwright.changes.config.ts
```

Set `CORTEX_REVIEW_CAPTURE_DIR` to retain individual UI screenshots from that run.

## Releases

The [release workflow](.github/workflows/release.yaml) follows
[c2j's release pipeline](https://github.com/colony-2/c2j/blob/main/.github/workflows/release.yaml):

1. A push to `main` runs the test suite on Linux x86_64, Linux ARM64, and macOS.
2. Passing tests allow automatic version tagging (`vMAJOR.MINOR.PATCH`, patch by
   default, using `anothrNick/github-tag-action`).
3. The workflow builds the UI, embeds it into four Go binaries, and injects the
   release version, commit, and build date.
4. Optional Apple signing and notarization run before packaging. GitHub Releases
   receive `cortex_<version>_<Linux|Darwin>_<x86_64|arm64>.tar.gz`, checksums, and
   generated release notes.
5. The workflow packs and installs `@colony2/cortex` to smoke-test the published
   download, then publishes it to npm.

GitHub Actions needs permission to write repository contents and npm publishing
access: configure `NPM_TOKEN` or an npm trusted publisher for this repository's
`release.yaml` workflow. `READ_ALL_C2_REPOS` supplies private Go module access
when needed. For macOS signing, configure all five secrets: `MACOS_SIGN_P12`,
`MACOS_SIGN_PASSWORD`, `APPLE_API_ISSUER`, `APPLE_API_KEY_ID`, and `APPLE_API_KEY`.
With none configured, macOS binaries are unsigned; a partial configuration fails
the release. These secret names match c2j.

### Pending input discovery and upgrades

The UI discovers input requests from the shared pending list and stream. It reads
`GET /api/projects/{tenant}/user-inputs/{job}` only for a selected advertised
request version. History and job-status refreshes continue independently.
Disconnected discovery retains readable review content and drafts while response
controls wait for a fresh snapshot. Retry refreshes discovery before details.

The details GET preserves its existing 200 JSON object for pending input. For a
known job whose input is no longer pending, it now returns **204 with no body**
and `Cache-Control: no-store`. Clients must check 204 before parsing JSON. Missing
jobs and wrong tenants still return 404; operational failures remain errors.
The pending list continues to return 200 with `[]` for no pending requests.

Upgrade the Cortex server and UI together, and reload existing tabs. External
clients of this Cortex route must support 204. There is no migration, new
availability route, worker upgrade, or change to c2j's standalone management API.
