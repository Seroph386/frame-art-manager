# Development steering

## Product direction

Deliver an independently usable decorative-art library in small, tested increments: local import and catalog, image preparation and preview, museum discovery, collections and approval, approved asset hosting and export, then optional HA retrieval integration. Device scheduling and display control remain outside this application. Prioritize a working vertical slice over a broad scaffold. No paid service dependency, required cloud account, telemetry or external AI. All core library and preparation functionality works offline. Internet access is optional for explicitly requested provider operations. Backup and restore of user-owned originals, derivatives, configuration and collections are a stable-release requirement.

## Architecture and implementation

Use TypeScript on Node.js as the application language. Target Fastify, React/Vite, Sharp/libvips, SQLite and filesystem storage. The initial museum adapter uses native Fetch and Node's built-in test runner. Keep processing independent of HTTP handlers and UI. Introduce packages as needed with a committed lockfile and reproducible npm ci installation. Configuration and storage locations must be injectable. Keep source adapters and publishing adapters separate from the core.

Node executes server and test TypeScript with native strip-only mode. Keep erasableSyntaxOnly enabled in tsconfig; avoid constructor parameter properties, enums and other syntax that requires runtime transformation. Use explicit class fields and assignments. A successful frontend build is not a substitute for passing native Node tests.

Prefer explicit types, small testable functions, actionable errors, bounded network timeouts and predictable retries for safe operations. Do not retry ambiguous state-changing requests blindly. Pin or constrain dependencies and document installation; review new dependencies for licensing and maintenance. Use migrations for schema changes once persistent catalog storage exists.

## Provider integration

The provider registry, provider-scoped provenance, Settings > Artwork providers, per-provider request budgets and persistent cache are implemented for Met, Chicago and Cleveland. Unified discovery now supports up to eight selected sources with a single append-only Load more action, hidden independent cursors, bounded three-adapter concurrency and grouped retry for incomplete sources. Preserve existing card order and identity while navigating. Next refine settings; introduce server-side credential management before adding a key-based provider. Every new provider must document verified upstream limits, terms and rights rules with source links and review dates; enforce a lower application ceiling, allow users to lower it, and handle unknown limits conservatively. Disabled providers must not send requests. Test concurrency, retries, caches and redaction offline. See [provider requirements](PROVIDERS.md).

## Artwork and data integrity

Preserve originals byte-for-byte. Store source, artist, title, license, source identifier/URL where applicable, hashes and derivative provenance. Enforce provider-specific retrieval and usage terms and reverify eligibility at ingestion. The Met remains CC0-only through its API. Future providers may permit additional licenses or explicit personal use where the provider permits automated retrieval, preparation and intended local display. Keep the default open-access-only; never bypass restricted access. Manual imports may record user-owned, user-licensed, personal-use, Creative Commons, AI-generated or unknown rights without requiring proof of ownership. Preserve known attribution and restrictions, avoid granting rights not established by the source, and keep private libraries private by default. Record processing options and keep derivative identity distinct from original identity.

Use generic versioned output profiles rather than a fixed TV model or universal 16:9 requirement. The initial Samsung-compatible full-screen preset prefers 3840x2160, minimum recommended source crop 1920x1080, flattened RGB/sRGB baseline JPEG or PNG, target no more than 5 MiB. Other display dimensions, orientations, color capabilities and byte limits may be added independently. Preserve originals and allow multiple independently approved derivatives per artwork. Do not silently crop originals. Expose preparation and approval explicitly. Studio supports bounded custom dimensions, positioning, fit, matte, grayscale and baseline JPEG quality. V2 adds zoom, independent source-edge trimming and asymmetric mattes; old recipes retain neutral defaults. New studio sessions resize to the selected output by default, including conventional upscaling when necessary; report actual upscaling and source crop resolution. An advanced preserve-source-resolution option disables enlargement: crop rejects insufficient pixels and contain pads. Legacy saved recipes retain their recorded setting (missing values mean false). Never imply interpolation restores original detail. Group less-used trim, asymmetric matte and encoding controls into progressive disclosure. Render temporary previews automatically after a short debounce (250 ms), serialize renders and discard obsolete responses. Keep the last image visibly marked as updating until the current preview is displayed, and disable approval/save while pending, stale or failed. Do not write to disk or database until an explicit approval or draft save with the reviewed JPEG hash; reject mismatches. Permit explicit deletion of unapproved derivatives only, including legacy drafts, without touching originals or other versions. No automatic cleanup of existing user artwork. Persist exact rendered derivatives, recipe version, content hash and review state; approval permits local download, not network publication. Output is capped at 5 MiB. Dithering, managed profile CRUD and remote publishing are later increments.

Treat filenames, uploads, manifests, remote responses and artwork metadata as untrusted. Prevent traversal and symlink escapes before file access. Bound image size and decoding resources; validate actual content, not only extensions or headers. Use atomic writes where practical. Do not expose arbitrary filesystem paths through an API. Never scan or operate on the excluded reminder directory.

## Collections

Collections are named groups with stable IDs and optional descriptions. Membership references original artwork IDs (many-to-many), not duplicated images or paths. Only approved prepared versions are eligible for display asset retrieval; approval changes immediately affect eligible listings. Report distinct ready artwork counts separately from approved version counts. Support bulk add/remove with atomic validation, rename without changing IDs and explicit non-destructive collection deletion. Preserve existing artwork and recipes with additive SQLite schema initialization. The current collection asset endpoint is loopback-only and returns all approved variants; consumers must select a suitable variant per artwork rather than overweight multiple versions in a rotation. Authenticated, bounded/paginated remote delivery and variant selection policies are later increments. Home Assistant owns rotation schedules and playback state.

## Integration safety

Expose a generic authenticated read-only asset retrieval contract, with stable IDs, pagination, content hashes, profile metadata and collection membership. HA-specific glue belongs on the consumer side; do not implement device protocols, upload state mappings or rotation schedules in the core. Validate HA service capabilities before any separately authorized integration test; uploads may wake TVs. No automatic deletes or overwrites, no credentials in logs or fixtures, and only explicitly approved derivatives may be published. Do not touch existing reminder automations or images. Live tests require explicit scope and approval, and are performed through the infrastructure testing workflow.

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
