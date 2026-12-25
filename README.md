# Araxia

Your agent asks. Your fingerprint answers, for exactly that and nothing else.

This is version 2, in progress on the `v2` branch. The hackathon version is kept under the tag `hackrice-2026`.
Files removed from the tree stay in git history, including a device address and a serial number that were
committed before this cleanup.

## Layout

- `packages/core`: action format, RFC 8785 canonical JSON, challenge, receipt, verification, mailbox encryption, test vectors. WebCrypto only, no dependencies.
- `packages/gate`: the `araxia` program that runs on your machine.
- `site/`: static pages and a few functions.
- `bridge/`, `capture/`, `analysis/`: the heart rate band presence work.
- `docs/`: claims, threats, band notes.

## Checks

    npm install
    npm run check

Ports 42030 to 42039 are reserved for local servers.
