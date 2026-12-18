# Cron, queues and workers

## Cron route

```ts
export async function GET(request: Request) {
  if (!isAuthorizedCron(request)) return new Response("unauthorized", { status: 401 });
  for (const firm of await firmsDueForBrief()) {
    await atomicunit.withActivity({ accountId: firm.id, userId: null, featureId: "weekly_brief", activityId: "generate_weekly_brief" }, () => writeBrief(firm));
  }
  return Response.json({ ok: true });
}
```

`userId: null` says that no person asked for this, so it isn't reported as missing. Shared work uses the same call with `accountId: null`. If customers are `named`, add `accountName: firm.name`.

## Queue

Where the job is added, save the context with it:

```ts
await queue.add("summarize", { documentId, costs: atomicunit.serializeContext() });
```

In the worker, restore it and name the job:

```ts
worker.process("summarize", (job) =>
  atomicunit.runWithContext(job.data.costs, () =>
    atomicunit.withActivity({ featureId: "documents", activityId: "summarize_document" }, () => summarize(job.data.documentId))));
```

The saved context holds only what the policy allows, and no names. If the policy has become stricter while a job waited, the worker applies the new one. If the worker reads jobs from a database table, add one JSON column, or rebuild the context from the ids the row already has:

```ts
atomicunit.withContext({ accountId: row.firm_id, userId: row.requested_by }, () => run(row));
```

A retried job is a new execution, and what it spends is a new cost.

## Their environment

A worker or script is a process of its own, which often doesn't read `.env.local`. Don't add code to the app to load it: costs aren't worth a worker that doesn't start. Tell the owner which processes need `ATOMICUNIT_INGESTION_KEY` and `ATOMICUNIT_ID_SECRET`, and start each one once, as step 7 of `SKILL.md` says.

## Scripts

End with `await atomicunit.flush()`, or the process can exit before anything is sent.
