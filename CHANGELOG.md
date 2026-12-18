# Changelog

## 0.9.9

This changelog starts here. The SDK reads only keys that start with `atomicunit_` and settings that start with `ATOMICUNIT_`, and is created with `createAtomicUnit`. An app on an earlier version that uses other names needs a new key from AtomicUnit's Setup and the `ATOMICUNIT_` settings before it upgrades. Otherwise the SDK measures and sends as before.

What the SDK sends, and what stays compatible between versions, is now described in `docs/event-format.md` in the repository.
