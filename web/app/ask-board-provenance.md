# Ask practice board

Cortex pins `@askme/practice-board@0.1.0` to `/packages/practice-board` in
`colony-2/askme` at commit `7b90fbdab5c2bea3e4ad1e8e7a9b643eb6732d56`. Use
`pnpm install --frozen-lockfile` from the Cortex checkout with pnpm 10.0.0
and scripts enabled. pnpm fetches the pinned Git source, installs the board's
build dependencies from Ask's nested pnpm lockfile, and runs its `prepack`
build. Cortex uses its own React 18.3.1 to load the packaged JS and CSS.

The previous pin, `4c33130f7f2eefc5ffa2e31a1ebd05266eff085e`, was verified by Ask
Verify job `0zIN0vlcKePBon6zzh3DbzqboXA` (task 136) and landed in receiver job
`C26Zq3VcENBCjrMx42Ni0jWXNatpT`. Reuse approval
`d6ab7b7f-81d2-43b5-aef0-a730c76ea32c` and no-notice confirmation
`13fe59bb-4271-4004-a36d-15129b841957` were recorded for that pin. The
new pin changes packaging and verification, not the board implementation.
