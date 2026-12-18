# AtomicUnit SDK

`@atomicunit/sdk` and its integration guide. It records what an app's AI and other paid services do, who it is for and what it costs, and sends that to AtomicUnit. It isn't a tool for logs, errors or response times, so never promise those.

- This repository stands alone. AtomicUnit only receives what the SDK sends: nothing here may need its code, its private addresses or an account to build, test or release.
- The SDK must never break or slow an app, change a provider's answer, or send content. No runtime dependencies.
- The reporting policy is the app owner's choice. The SDK applies it before queueing; anything new that could identify a customer, user, feature, agent or activity must go through it.
- Unknown is never sent or shown as zero. Never invent a price, an identity or a result.
- The event format is owned here: `docs/event-format.md`, `src/schema.ts`, `test/rules.ts` and `docs/event-examples.json` change together. Every released version stays in use, so follow "Compatibility" in that document: only add, and a receiver must accept an addition before an SDK that sends it is released.
- `guide/` is the guide's only source. `guide/references/services.md` is made from `guide/services.json`: `npm run services:build`.
- Changing behavior means updating the tests, the guide, the changelog and the version together: `package.json`, `src/version.ts`, `CHANGELOG.md`, `guide/SKILL.md` (two places), `guide/references/sdk.md` and the validator's version.
- Before finishing: `npm run build && npm run typecheck && npm test && npm run release:check`.
- A released version never changes. Releasing, and publishing to npm, are the maintainers' decisions.
- Nothing personal, no secrets and no keys in any file or commit. Maintainers commit as "AtomicUnit <admin@atomicunit.io>".
