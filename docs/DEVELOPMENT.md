# Development steering

## Product direction

Deliver an independently usable decorative-art library in small, tested increments: local import and catalog, image preparation and preview, museum discovery, collections and approval, export, optional HA publishing, then TV-specific scheduling. Prioritize a working vertical slice over a broad scaffold. No paid service dependency. External services are optional sources, not required for browsing local artwork.

## Architecture and implementation

Use TypeScript on Node.js as the application language. Target Fastify, React/Vite, Sharp/libvips, SQLite and filesystem storage. The initial museum adapter uses native Fetch and Node's built-in test runner. Keep processing independent of HTTP handlers and UI. Introduce packages as needed with a committed lockfile and reproducible npm ci installation. Configuration and storage locations must be injectable. Keep source adapters and publishing adapters separate from the core.

Prefer explicit types, small testable functions, actionable errors, bounded network timeouts and predictable retries for safe operations. Do not retry ambiguous state-changing requests blindly. Pin or constrain dependencies and document installation; review new dependencies for licensing and maintenance. Use migrations for schema changes once persistent catalog storage exists.

## Artwork and data integrity

Preserve originals byte-for-byte. Store source, artist, title, license, source identifier/URL where applicable, hashes and derivative provenance. Verify museum public-domain status at ingestion. Do not misrepresent AI-generated or personal image rights. Record processing options and keep derivative identity distinct from original identity.

Prefer 3840x2160 full-screen derivatives, minimum 1920x1080, 16:9, flattened RGB/sRGB PNG or baseline JPEG, target no more than 5 MiB. Native-aspect artwork and matte presentation may use a separately documented profile. Do not silently crop originals. Expose preparation and approval explicitly.

Treat filenames, uploads, manifests, remote responses and artwork metadata as untrusted. Prevent traversal and symlink escapes before file access. Bound image size and decoding resources; validate actual content, not only extensions or headers. Use atomic writes where practical. Do not expose arbitrary filesystem paths through an API. Never scan or operate on the excluded reminder directory.

## Integration safety

Use configurable HA destinations and independently keyed TV upload mappings. Validate capabilities and response schemas against the installed integration before relying on them. Default selection to non-waking behavior where supported; distinguish selection from upload because upload may wake a TV. No automatic deletes or overwrites. No credentials in logs or fixtures. Publish only explicitly approved derivatives. Do not touch existing reminder automations or images; future scheduling must avoid interference without modifying that system. Live tests require explicit scope and approval, and are performed through the infrastructure testing workflow.

## Testing and CI

- Unit tests for processing, manifests, storage boundaries and catalog behavior.
- Regression tests for every fixed defect; negative cases for malformed files, traversal, symlinks and duplicate handling.
- Mock source and HA responses, including failures, timeouts and skipped actions.
- Use temporary directories and synthetic artwork fixtures, not personal images.
- Run `npm test` on every push and pull request through GitHub Actions on Node 22 and 24. Inspect results for the commit under review; do not treat a queued or unavailable run as passing.
- Add strict type checking, dependency installation via npm ci once a lockfile exists, and build verification as the application gains these components. Add integration tests for the API, browser tests and Docker build checks when those layers exist.
- Audit the complete npm lockfile and production dependencies on every CI run; high and critical findings fail CI. Resolve affected packages with targeted upgrades and regenerate the lockfile deliberately, never use an unreviewed force fix. Run type checks, builds and regression tests after upgrades.
- Live public API smoke checks are separate and manually invoked; an external outage should not block offline tests. No live device tests or deployment in CI until separately approved.
- Report exact test commands and results, including skipped or unavailable checks.

## Assisted development and review

Start by reading AGENTS.md and architecture. Check branch state and relevant code; distinguish observed facts from assumptions. For substantial work, give a brief implementation plan, then implement and verify in the same work session where possible. Seek input only for consequential unresolved product or safety decisions. Do not repeatedly ask for known information. Never claim code was written, committed, tested or deployed unless confirmed.

Use focused commits with descriptive messages. Review diffs for accidental secrets, private identifiers, unrelated changes, unsafe defaults and missing tests before publishing. Use pull requests for reviewed releases to main. Keep a human-readable summary of behavior changes and risks. Update this steering guide when a durable project decision changes; do not silently override a previous constraint. Public documentation must use generic examples. Keep household-specific integration contracts outside the public repository.

## Definition of done

Requested behavior implemented; relevant tests added and executed or limitations explicitly documented; docs and config examples current; no private data or protected reminder artifacts introduced; changes committed to the agreed development branch when authorized; final report includes verifiable references and remaining blockers. A plan or scaffold alone is not a completed feature.
