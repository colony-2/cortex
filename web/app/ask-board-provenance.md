# Ask practice board

Cortex uses `@askme/practice-board@0.1.0` from the landed `colony-2/askme`
commit `4c33130f7f2eefc5ffa2e31a1ebd05266eff085e`. Ask Verify job
`0zIN0vlcKePBon6zzh3DbzqboXA` (task 136) verified that revision; receiver job
`C26Zq3VcENBCjrMx42Ni0jWXNatpT` records its landing. Reuse approval
`d6ab7b7f-81d2-43b5-aef0-a730c76ea32c` covers this pin; confirmation
`13fe59bb-4271-4004-a36d-15129b841957` requires no notices.

From a Cortex checkout run `bash scripts/install-web-deps.sh` (Git, npm and
pnpm required). The script verifies the detached Ask checkout's SHA, runs
`npm ci --ignore-scripts` and `npm run build` in its package directory, and
materializes the manifest and built exports in an ignored, SHA-specific
directory. The build copies the shared JS and CSS from Ask's `app/static/`.
Cortex's frozen lockfile resolves that directory with the host React 18.3.1;
the export does not carry its build-time `node_modules`. No archive, registry
board package, or added lifecycle permission is used. Remove
`web/app/.prepared-ask-board/` to force a fresh fetch and build.
