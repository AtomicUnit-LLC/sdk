# Attribution

| Field | What it is | Where it comes from |
|---|---|---|
| `accountId` | Who pays: the firm, workspace or organization | The verified session |
| `userId` | The person who acted | The verified session |
| `featureId` | What the customer would call it: `insights`, `weekly_brief` | A fixed id in code |
| `activityId` | One kind of work within a feature: `generate_insight` | A fixed id in code |
| `agentId` | The agent that did the work, if one did: `research` | A fixed id in code, or the database id of an agent a customer created |

Set only what the policy tracks. If code passes something the policy doesn't allow, the SDK leaves it out.

## Rules

- Use ids the app already has: database ids that never change. Never emails, names or anything typed by a user.
- Take customer and user ids from the verified session, never from a request body or query string.
- Feature, activity and fixed agent ids are a small fixed list, in `snake_case`. Never build them from data. Renaming one splits its history.
- Customer and user are separate. Don't fill `userId` with the customer's id to avoid a blank.
- If user ids are only unique within a customer (two customers can each have a user `1`), set `userIdScope: "customer"` when creating the client, and always give `accountId` together with `userId`. Unless customers are `named`, this also needs `ATOMICUNIT_ID_SECRET`: otherwise the customer could be guessed from the user's id.

## `null`, or left out

| You pass | It means | The owner sees |
|---|---|---|
| an id | known | the customer, user or feature |
| `null` | there is none, by nature | "No user involved": not counted as missing |
| nothing | inherited from outside, or never set | "Not known": counted as missing |

Use `null` for the user of a nightly job and the customer of shared work. Never use it to hide something you couldn't find. A missing agent always means no agent.

## Anonymous ids

Under `anonymous`, the app's own id never leaves the app. The SDK replaces it with a code, for which it needs a secret that only the app knows. That goes for every id, also a random one or a row number: whether an id says something can't be told from its shape.

1. Check whether `.env.local` already has `ATOMICUNIT_ID_SECRET`, without showing its value. If it has one, keep it.
2. Otherwise create one without showing it, in that git-ignored file: `printf 'ATOMICUNIT_ID_SECRET=%s\n' "$(openssl rand -base64 48)" >> .env.local`
3. Add `ATOMICUNIT_ID_SECRET=` to `.env.example`.
4. Tell the owner to add one to the production host, the same way they add other secrets; give them a command that creates it there without showing it, if the host has one.

The SDK reads the variable itself, so there is nothing to add in code. `idSecret` is only for an app that keeps its secrets somewhere else.

Without the secret the SDK leaves anonymous ids out and reports `identity_unresolved`. The costs still arrive, without the customer or user.

Records the app sends with its own ids, such as `recordCost` with a `sourceId`, or anything with an `eventId`, need the secret too unless customers and users are both `named`. Without it they are left out and reported as `reference_left_out`. Wrapped provider calls don't.

About the secret:

- It never leaves the app, and AtomicUnit never needs it. It isn't the ingestion key.
- Each environment has one, and it must not change. A new secret gives everyone a new anonymous id: costs already recorded stay under the old ones. Don't generate it when the app starts.
- The owner should keep a copy where they keep other production secrets. If it is lost, only the link between old and new ids is lost, not any cost.
- With it, customer and user ids are replaced in `named` mode too, so switching between named and anonymous keeps one history. Adding it to an app that already sends ids starts new ones; so don't add it to an app where nothing is anonymous, unless it sends records with its own ids.

Anonymous ids are the same each time, so costs can be added up. That makes them pseudonyms: someone with access to the app's own database could still tell who is who.

## Names

Only for dimensions that are `named`.

### Customers and users

```ts
atomicunit.withContext({ accountId: firm.id, accountName: firm.name, userId: user.id, userName: user.fullName }, run);
```

- `accountName`: the firm's or workspace's name. `userName`: the person's name as the app shows it.
- Only the name. Never an email address, even where the app shows one in place of a name. Never a phone number, postal address, date of birth, title or note. AtomicUnit refuses text with an `@`, but it can't recognize the others: look at what the app really keeps in that field, and leave the name out if it holds more.
- Take names from the same verified session or record as the ids. If that has only ids, add the name to a query that already runs. If none does, leave the name out and say so: the owner can type it in AtomicUnit.
- The SDK sends each name once, not with every cost, and only for customers and users that cause something to be recorded. There is nothing to sync.

### Features and agents

These are a fixed list, so name them once, where the client is created:

```ts
createAtomicUnit({
  policy: { … },
  featureNames: { insights: "Insights", weekly_brief: "Weekly brief" },
  agentNames: { research: "Research agent", triage: "Triage agent" },
});
```

Use the words the app shows its users. Every named `featureId` and fixed `agentId` in the code needs an entry. Activities need no name: `generate_insight` is shown as "Generate insight". The owner can rename anything in AtomicUnit.

## Agents

Set `agentId` on the activity the agent runs, so all its calls belong to it. When one agent calls another, give the second its own `withActivity` with its own `agentId`; each cost belongs to the innermost:

```ts
await atomicunit.withActivity({ featureId: "insights", activityId: "plan_research", agentId: "planner" }, async () => {
  const plan = await makePlan(question);
  return atomicunit.withActivity({ activityId: "run_research", agentId: "research" }, () => research(plan));
});
```

If customers create their own agents, use the agent's database id. If agents are `named`, pass its name beside it: `{ agentId: agent.id, agentName: agent.name }`.

`agentId` is inherited like the other ids. If an agent starts work that isn't its own, pass `agentId: null` there.

## Where to set it

As early as the identity is known, and as few times as possible:

1. `withContext({ accountId, userId }, …)` in the shared helper that authenticates requests, if it can wrap the handler; otherwise in each entry point.
2. `withActivity({ featureId, activityId }, …)` around the work, usually in the function that does it.

Context is carried by Node's AsyncLocalStorage, so it follows `await`, promises and timers started inside. It doesn't follow a message queue, another process, or a callback registered earlier by someone else.

Never keep the current user in a module-level variable.

## Work for no one in particular

A nightly refresh used by every customer is shared. Record it once, with a feature and activity and no customer:

```ts
await atomicunit.withActivity({ accountId: null, userId: null, featureId: "data_refresh", activityId: "nightly_sync" }, () => sync());
```

Don't split it up or assign it to whoever triggered it.

A job for one customer carries that customer's `accountId`, and `userId: null` unless a person asked for it.
