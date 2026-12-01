# Frame Art Manager architecture

## Scope

An open-source, local-first, device-independent application for discovering, importing, preparing, cataloging and distributing decorative artwork. Samsung Frame is the first compatibility target; other art televisions, digital frames, e-ink displays and independent applications may consume the same library. Home Assistant is an optional consumer and owns device control through existing integrations. Infrastructure testing is separate from application development.

All core services run on the user's host. No required cloud accounts, hosted backend, external AI, or telemetry. Internet access is optional for explicitly requested provider discovery and imports. Backup and restore of originals, derivatives, collections and settings are required before a stable release.

## Components

- TypeScript on Node.js for the backend and source adapters, initially using native Fetch with bounded responses and injectable transport.
- Fastify API, React/Vite frontend and Sharp/libvips image validation are implemented in the migration preview. The new writable library is separate from the legacy library by default. The first preparation studio generates separate JPEG derivatives from immutable originals and supports local approval-gated downloads. Named collections now support many-to-many artwork membership, stable collection IDs, approval-aware ready counts and local approved-version listings. The opt-in read-only approved asset service runs on a distinct listener. Docker packaging and explicit LAN administration configuration are implemented; both published ports default to loopback. Actual remote TLS proxy deployment remains to be validated.
- SQLite catalog and configurable filesystem storage for originals and derivatives. Preserve originals and record attribution, license, hashes and provenance. Settings supports verified portable backups and explicit collision-aware merge restore into the current library, with a pre-restore recovery point. See [backup and restore](BACKUP-RESTORE.md).
- Museum discovery (Met Open Access initially), generated artwork and explicit personal imports. The Met now has persistent settings, a shared bounded request gateway, local preview proxy, cache and usage statistics. A provider registry now supplies a shared discovery, preview, download and connection-test interface, per-provider gateways, bounded parallel multi-provider discovery, a stable append-only feed with hidden independent pagination and additive provider-scoped provenance. Met, Chicago and Cleveland are implemented production adapters; Chicago requires a locally configured contact address, not a cloud account. Smithsonian Art & Design is a fourth adapter with app-managed encrypted API key storage or an optional separately mounted key file, and string source IDs; live validation remains separate. Chicago, Cleveland and Smithsonian share a bounded index of policy-controlled cached search records, avoiding redundant object lookups for thumbnails. Met uses its individual object cache. Visible-only discovery previews cancel queued work when the browser disconnects, without interrupting shared live requests or explicit imports. Wikimedia Commons is a fifth opt-in adapter using batched file metadata, the shared search cache and exact CC0/public-domain license labels. Attribution-required Commons licenses are deferred until export/display attribution support exists. Additional adapters follow. See [provider requirements](PROVIDERS.md).
- Review and approval before export or publication. Support crop-to-fill and preserve-composition options through generic, versioned output profiles: dimensions, orientation, fit, format, color treatment, matte and byte budget. The first preset targets 3840x2160 full-screen 16:9; other dimensions and portrait or grayscale profiles may be added without device-specific code. Multiple derivatives can coexist for one original.
- Versioned read-only asset and collection API, authenticated with locally managed revocable bearer tokens, is implemented on a distinct loopback listener. A trusted private HTTPS reverse proxy can expose the consumer service independently from administration. Administration supports explicit private origins and optional local password-file authentication. See [deployment](DEPLOYMENT.md). Consumers retrieve approved derivatives by stable ID or collection and resolution/profile. Optional approved-file exports remain future work. See [asset API](ASSET-API.md).
- Optional thin Home Assistant companion for asset retrieval and browsing. Home Assistant or the downstream consumer owns device-specific uploads, display control, scheduling and content IDs. No Samsung protocol implementation, vendor-specific adapter matrix or independent scheduling engine in the core.

## Safety boundaries

Existing household reminder artwork and automations are not managed by this project. Never traverse, import, validate, publish into or modify a `bins` directory. Do not import existing reminder artwork even if stored elsewhere. Publish only approved artwork into a dedicated configured destination, never a shared parent directory. Never delete existing TV artwork automatically. Selection must avoid interrupting active viewing; uploads may wake a powered-off TV and need explicit approval. No live operations are performed by default.

## Development

`devl` is the development branch; `main` is for reviewed releases. Keep runtime libraries, databases, credentials, household configuration and actual artwork out of source control. Tests must run without Home Assistant or a TV. Integration tests are separately authorized. No automatic infrastructure deployment is enabled initially.

## Migration and verification

The TypeScript migration starts with the museum adapter. Keep the Python preview intact until feature parity and existing catalog compatibility have been verified. GitHub Actions runs offline unit tests on Node 22 and 24 for pushes and pull requests. Live museum smoke tests are separate from CI and never call Home Assistant or televisions.

## First milestone

A locally runnable gallery with import, validation, preparation, review and export. Museum search is already implemented; approved asset distribution and optional HA retrieval compatibility follow preparation and collections. See [HA companion design](HA-COMPANION-PROPOSAL.md). The original Stage 1 validator is a baseline, not a production-ready security boundary.
