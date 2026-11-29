# Agent instructions

Applies to the entire Frame Art Manager repository. Human instructions take precedence. Read [architecture](docs/ARCHITECTURE.md) and [development steering](docs/DEVELOPMENT.md) before changing code.

## Mission and boundaries

- Build a standalone, open-source, local-first decorative artwork manager. Home Assistant is an optional integration, not a required runtime.
- Develop in this repository under ChatGPT-assisted ownership. OpenCode is reserved for explicitly authorized infrastructure interaction and integration testing, not application development.
- Existing household reminder artwork and automation are entirely excluded. Never traverse, import, validate, publish to, archive or modify any protected `bins/` path. Do not use copies of the existing reminder artwork.
- Preserve source originals and provenance. Do not assume museum images are public domain without checking source metadata.
- No real HA or TV calls, deployment, power changes, deletion, or automation changes without explicit authorization. Uploads may wake TVs. Avoid interrupting viewing.
- Support multiple independently configured TVs; no hardcoded household identifiers, hosts, credentials or paths.
- This is a public repo. Do not commit actual artwork, runtime databases, secrets, private inventory, device identifiers or household-specific configuration.

## Working agreement

1. Inspect current branch, relevant files, tests and outstanding changes before editing. Respect concurrent work.
2. Work on `devl` or a focused branch from it; do not push directly to `main`, merge, force-push or deploy without authorization.
3. Make the smallest coherent implementation that meets the request. Avoid unrelated refactors, speculative abstractions and unnecessary dependencies.
4. Add or update tests for behavior changes and regressions. Use offline fixtures and mocked integrations; no live device tests by default.
5. Run relevant checks and report actual results, not expected results. If a check cannot run, disclose why.
6. Update docs and examples with behavior or configuration changes. Record consequential decisions in development documentation.
7. Report changed files, commit or PR references, tests, unresolved issues and any assumptions. Do not claim completion for unimplemented work or promise background work.

See docs/DEVELOPMENT.md for detailed quality, security and review expectations.
