# Agent instructions

Applies to the entire Frame Art Manager repository. Human instructions take precedence. Read [architecture](docs/ARCHITECTURE.md) and [development steering](docs/DEVELOPMENT.md) before changing code.

## Mission and boundaries

- Build a standalone, open-source, local-first, device-independent artwork curation and asset distribution platform. Home Assistant is an optional consumer, not a required runtime. Samsung Frame is the initial compatibility target, not the product boundary.
- Core application, gallery, preparation, collections and asset retrieval must operate offline without required cloud services, external accounts, telemetry or external AI. Network access is limited to explicitly initiated external provider operations; optional provider credentials remain local. Backup and restore of user-owned library data are release requirements.
- Develop in this repository under ChatGPT-assisted ownership. OpenCode is reserved for explicitly authorized infrastructure interaction and integration testing, not application development.
- Existing household reminder artwork and automation are entirely excluded. Never traverse, import, validate, publish to, archive or modify any protected `bins/` path. Do not use copies of the existing reminder artwork.
- All artwork providers must support explicit enablement, documented usage policy and conservative backend-enforced budgets; user credentials are server-side only. Follow [provider requirements](docs/PROVIDERS.md).
- Minimize upstream requests before optimizing request speed. Reuse local originals, permitted cached metadata and thumbnails, and coalesce concurrent duplicate requests. No speculative prefetch or redundant lookups for implementation convenience. Provider changes must include request-count regression tests and justify any added network calls or increased limits.
- Preserve source originals and provenance. Do not assume museum images are public domain without checking source metadata.
- No real HA or TV calls, deployment, power changes, deletion, or automation changes without explicit authorization. Uploads may wake TVs. Avoid interrupting viewing.
- Keep display control, scheduling, device-specific APIs and device content IDs outside the core application. Support generic output profiles and approved asset retrieval; HA and other consumers own device-specific delivery. No hardcoded household identifiers, hosts, credentials or paths.
- This is a public repo. Do not commit actual artwork, runtime databases, secrets, private inventory, device identifiers or household-specific configuration.

## Technology and CI

- TypeScript/Node.js is the approved application stack. Target Fastify, React/Vite, Sharp/libvips and SQLite. Keep Python as a temporary migration reference until parity is verified.
- Preserve existing original files and catalog records; verify compatibility against a copy before cutover.
- Every behavior change requires tests in the same change. Run `npm test` locally where possible and inspect the GitHub Actions CI result on the actual commit before declaring verification complete. Required checks must pass before merge. Never conflate mocked museum tests with live connectivity.

## Working agreement

1. Inspect current branch, relevant files, tests and outstanding changes before editing. Respect concurrent work.
2. Work on `devl` or a focused branch from it; do not push directly to `main`, merge, force-push or deploy without authorization.
3. Make the smallest coherent implementation that meets the request. Avoid unrelated refactors, speculative abstractions and unnecessary dependencies.
4. Add or update tests for behavior changes and regressions. Use offline fixtures and mocked integrations; no live device tests by default.
5. Run relevant checks and report actual results, not expected results. If a check cannot run, disclose why.
6. Update docs and examples with behavior or configuration changes. Record consequential decisions in development documentation.
7. Report changed files, commit or PR references, tests, unresolved issues and any assumptions. Do not claim completion for unimplemented work or promise background work.

See docs/DEVELOPMENT.md for detailed quality, security and review expectations.
