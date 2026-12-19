# @atomicunit/sdk

AI and software observation: see what your app's AI and other paid services do, who it's for and what it costs, at whatever level of detail you choose. Server-side TypeScript and Node.js.

It observes use and cost. It isn't a logging, error or tracing tool, and works beside one.

```
npm install @atomicunit/sdk
```

Needs Node.js 22 or later, and a key from [AtomicUnit](https://www.atomicunit.io) to send anything.

```ts
import Anthropic from "@anthropic-ai/sdk";
import { createAtomicUnit } from "@atomicunit/sdk";

// Reads ATOMICUNIT_INGESTION_KEY and, for anonymous ids, ATOMICUNIT_ID_SECRET. Copy the policy from AtomicUnit.
const atomicunit = createAtomicUnit({
  policy: { revision: 1, customer: "anonymous", user: "anonymous", feature: "named", agent: "named", activity: "named" },
  featureNames: { insights: "Insights" },
});
const anthropic = atomicunit.wrapAnthropic(new Anthropic());

await atomicunit.withActivity(
  { accountId: firm.id, userId: user.id, featureId: "insights", activityId: "generate_insight" },
  () => generateInsight(anthropic),
);
```

- Your app keeps calling providers directly, with its own keys. This is not a proxy.
- You choose what is sent about customers, users, features, agents and activities. Without a policy, only total costs are. Anonymous ids are replaced using a secret that stays in your app, and left out if there is none. Never prompts, responses, documents or credentials.
- If AtomicUnit is down, slow or misconfigured, your app carries on as normal.
- No dependencies, no install scripts, one place where your running app uses the network for it (`dist/transport.js`). The separate checking script connects only if you pass `--send-test-event`.
- See for yourself: with `ATOMICUNIT_DRY_RUN=1` it prints exactly what it would send, and sends nothing. No key needed.

`flush()` waits for events queued so far, at most 5 seconds. Delivery is best effort: a process killed before it sends loses what it held. On serverless hosts pass `background`; in Next.js that is `after` from `next/server`.

The easiest way to add it is to give your coding agent the integration guide in `guide/SKILL.md`, which also documents every method, tested provider versions and known gaps. Check an integration with `node node_modules/@atomicunit/sdk/validate-integration.mjs`.

## The project

The SDK is a project of its own: it is built, tested and released from this repository, and AtomicUnit only receives what it sends. What that is, and what stays compatible between versions, is in [the event format](https://github.com/AtomicUnit-LLC/sdk/blob/main/docs/event-format.md).

To help, read [CONTRIBUTING.md](https://github.com/AtomicUnit-LLC/sdk/blob/main/CONTRIBUTING.md). Report a vulnerability as [SECURITY.md](https://github.com/AtomicUnit-LLC/sdk/blob/main/SECURITY.md) says, not in a public issue.

## License

[Functional Source License](https://github.com/AtomicUnit-LLC/sdk/blob/main/LICENSE) (FSL-1.1-MIT). You may read the code, change it and use it in your own applications, commercial ones too. You may not use it to make a product or service that competes with AtomicUnit. Each version also becomes available under the MIT license two years after its release. The LICENSE file is what counts.
