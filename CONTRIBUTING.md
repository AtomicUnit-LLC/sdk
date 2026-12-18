# Contributing

Bug reports, fixes and support for more services are welcome. For anything larger, open an issue first. Report vulnerabilities as [SECURITY.md](SECURITY.md) says.

You need Node.js 22 or later. No AtomicUnit account or key, and no provider keys: the tests use no outside network.

```
npm ci
npm run build && npm run typecheck && npm test && npm run release:check
```

Pull requests run the same commands. [AGENTS.md](AGENTS.md) has the rules a change must follow, for people as much as for coding agents. The ones that matter most:

- The SDK never breaks or slows an app, never changes a provider's answer, and never sends content.
- It has no runtime dependencies.
- What isn't known is reported as unknown, never as zero or a guess.
- What it sends is described in [docs/event-format.md](docs/event-format.md). Read "Compatibility" there before changing it.

To see what your change sends, run an app with `ATOMICUNIT_DRY_RUN=1`.

## Adding a service

Add it to `guide/services.json` and run `npm run services:build`. If the SDK should measure its client, add that in `src/adapters`, with the official package as a development dependency and a test against an imitation server, as in `test/service-clients.ts`. Counts come from the answer or the request, never from an estimate.

## Releases

Maintainers decide on releases. The version, changelog and guide change together, as AGENTS.md lists. Publishing a GitHub release tagged `v<version>` runs `.github/workflows/release.yml`, which tests, packs and publishes to npm. A released version never changes.
