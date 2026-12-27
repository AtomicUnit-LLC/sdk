# Next.js

For the Node.js runtime. The SDK doesn't run on the Edge runtime: a route with `export const runtime = "edge"` can't be instrumented; report it.

```ts
// lib/atomicunit.ts
import { after } from "next/server";
import { createAtomicUnit } from "@atomicunit/sdk";

// AtomicUnit: measures what this app's AI and other paid services use and cost. Never sends prompts or answers.
// What is tracked, and where: atomicunit.json. The policy is the owner's choice, made in AtomicUnit.
export const atomicunit = createAtomicUnit({
  policy: { /* the one you were given */ },
  background: after,
});
```

`after` lets Vercel keep the function running until costs are sent. Without it they can be lost when the response ends.

```ts
// lib/ai.ts: the only place the client is created
import Anthropic from "@anthropic-ai/sdk";
import { atomicunit } from "./atomicunit";

// AtomicUnit: measures usage and cost. Use this client for every call; one made without it isn't measured.
export const anthropic = atomicunit.wrapAnthropic(new Anthropic());
```

## Route handler

```ts
export async function POST(request: Request) {
  const { user, firm } = await requireSession();
  const input = await request.json();
  return atomicunit.withContext({ accountId: firm.id, userId: user.id }, async () => {
    const insight = await atomicunit.withActivity({ featureId: "insights", activityId: "generate_insight" }, () => generateInsight(input));
    return Response.json(insight);
  });
}
```

If customers or users are `named`, add `accountName: firm.name` and `userName: user.name` beside the ids.

## Server action

```ts
"use server";
export async function summarize(documentId: string) {
  const { user, firm } = await requireSession();
  return atomicunit.withActivity({ accountId: firm.id, userId: user.id, featureId: "documents", activityId: "summarize" }, () => summarizeDocument(documentId));
}
```

## Streaming response

Create the provider stream inside the context. The attribution is fixed when the call is made, so the stream can be read later, outside it:

```ts
const stream = atomicunit.withActivity({ accountId: firm.id, userId: user.id, featureId: "chat", activityId: "answer_question" }, (run) => {
  const s = anthropic.messages.stream(params);
  run.until(s.done());
  return s;
});
return new Response(stream.toReadableStream());
```

An activity normally ends when its function returns, which is before a stream finishes. `run.until(promise)` makes its outcome wait. Pass a promise that settles when the stream ends: the Anthropic and OpenAI stream helpers have `done()`; for a raw stream, use one that settles in the code that reads it.

## Server components

Wrap the data function the page awaits, not the JSX it returns: children render after the function has returned.
