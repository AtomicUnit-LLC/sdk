# Discovery

Read the code that answers the question and no more. Never read production data, and never send the repository anywhere.

| Dimension | Look at | Take the id from |
|---|---|---|
| Customer | What a subscription, invoice or workspace belongs to: billing tables, foreign keys, the tenant checked in middleware | The verified session, or the record a job is working on |
| User | The sign-in subject and the profile it leads to | The verified session |
| Feature | Navigation, page titles, route groups, what the product calls things | A fixed id in code, at the entry point |
| Agent | Agent definitions, orchestrators, workers where a model decides the next step | A fixed id in code, or the database id of an agent a customer made |
| Activity | The operation that causes the cost | A fixed id in code, around that operation |

## Customer and user

The customer is who pays the app's owner: a firm, workspace or organization. The user is the person who acted. They are separate.

- Don't confuse the app's customer with that customer's own clients, or with the owner's AtomicUnit account.
- In a consumer app where each person has their own subscription, they can be the same record. Set both from it, but only if the billing code shows that.
- If two things could be the payer, such as a workspace and the parent company it belongs to, ask which one. Don't assume it is the user.
- If there is no customer at all, such as an internal tool or an app with no accounts, write `not applicable: why` in `atomicunit.json`, and pass `null`.

## Features

A feature is something a customer would recognize: "Insights", "Weekly brief". Three endpoints and six helpers that produce an insight are one feature. Don't make one for each component, helper or endpoint.

- Use ids the app already has for this, such as analytics or feature-flag names, if they fit. Otherwise a short `snake_case` id.
- A helper used by two features doesn't set a feature. It inherits the one that called it.
- Work that serves the whole product, such as a nightly data refresh, is its own feature.

## Agents

An agent is a part of the app where a model works in steps and decides what to do next, usually with tools. A single model call isn't an agent, and neither are you. Most apps have none: then write `not applicable: no agents`, and set nothing.

## Activities

An activity is one kind of billable work in a feature: `generate_insight`, `summarize_document`. It is the kind of work, not one run of it: every run uses the same id. An app where each feature does one thing has one activity per feature.

## Evidence

For each dimension, write in `atomicunit.json` what you know, not how sure you feel:

| Evidence | Means |
|---|---|
| `verified by test` | A test you ran showed the right id arriving |
| `found in code` | You read the code that sets it |
| `ambiguous` | More than one reading is possible. Say which in `source` |
| `unresolved` | It should exist, but you couldn't find it |
