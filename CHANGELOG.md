# Changelog

## 0.9.11

Fixed: with `openai` 7.80 and later, streamed chat completions weren't recorded, nor shown as not measured. That includes services called through OpenAI's client, such as DeepSeek and Fireworks. Calls missed before can't be added afterwards. Nothing else changes, and no code has to.

## 0.9.10

The license is now the Functional Source License, FSL-1.1-MIT, instead of MIT: use in your own applications stays free, a competing product isn't allowed, and each version becomes MIT two years after its release. The SDK measures and sends as before.

## 0.9.9

This changelog starts here. The SDK reads only keys that start with `atomicunit_` and settings that start with `ATOMICUNIT_`, and is created with `createAtomicUnit`. An app on an earlier version that uses other names needs a new key from AtomicUnit's Setup and the `ATOMICUNIT_` settings before it upgrades. Otherwise the SDK measures and sends as before.

What the SDK sends, and what stays compatible between versions, is now described in `docs/event-format.md` in the repository.
