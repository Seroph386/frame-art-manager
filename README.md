# Frame Art Manager

Self-hosted artwork curation, preparation and asset distribution for digital displays. Samsung Frame is the first compatibility target; Home Assistant and other consumers can eventually retrieve approved artwork without the library implementing device-specific control. Standalone local use remains supported.

## TypeScript migration preview

The new TypeScript museum adapter is runnable on Node 22.16+ (Node 24 LTS recommended). The existing Python gallery is retained until migration parity is established. The TypeScript web preview uses Fastify, React/Vite, Sharp and SQLite. The web preview stores its own dedicated library under data-ts/ by default; it does not migrate or open the Python library automatically.

```sh
npm ci
npm run typecheck
npm run build
npm test
npm start
```

Open http://127.0.0.1:8080. Discover artwork, inspect previews, save verified Met originals, browse your gallery and import personal/generated PNG/JPEG files. Native development startup is loopback-only by default; no HA or TV operations. Use a dedicated writable library directory (absolute path, no symbolic links or protected paths); never point it at a shared media root or existing reminder art. Stop the legacy application before making a clean copy for any migration checks. The npm lockfile is committed; use npm ci for reproducible dependency installation.

Museum CLI diagnostics remain available separately:

```sh
npm run met:smoke -- Monet
npm run met:smoke -- Monet --pages 5
npm run met:smoke -- "Claude Monet" --page 2 --pages 1
```

[GitHub Actions](https://github.com/Seroph386/frame-art-manager/actions) runs the offline unit tests on Node 22 and 24 on pushes and pull requests. The optional smoke command makes real public museum requests, writes no files and is not part of normal CI. The smoke command reports raw matches, inspected records, eligible artwork, individual exclusion reasons and request failures. It skips up to three empty raw pages by default (configurable from one to five), stops at the first page with eligible images or request failures, and prints the next raw page if available. `--page` is one-based. An empty result does not imply that all search matches lack images. Rights must explicitly be public domain and the primary image must be on the allowed HTTPS museum host. CI also installs locked dependencies, checks TypeScript and builds the web interface. The initial preparation studio is available from each saved artwork in Gallery. Choose a landscape, portrait or custom output size (64–4096 pixels per dimension), preserve composition with a matte or crop to fill, adjust zoom, four independent source-edge trim percentages, placement and uniform or independent matte widths, and inspect the automatically updated exact JPEG preview without storing it. Use Approve this version or Save draft instead to persist the version; unapproved saved versions can be deleted explicitly. Approve the selected derivative before downloading it; revoke approval before deletion if needed. Existing originals remain unchanged. Prepared versions are stored under data-ts/prepared/ with catalog metadata. New studio sessions resize artwork to the selected output, upscaling only when needed. The preview reports actual enlargement. Advanced settings can preserve source resolution instead; crop then rejects insufficient pixels and preserve mode uses padding. Previously saved recipes retain their original settings. Baseline sRGB JPEG output is capped at 5 MiB. Collections are available from the sidebar: create, rename and delete named groups, search the gallery, select multiple artworks and save membership. Artwork can belong to multiple groups without duplication. Each collection lists approved display versions separately from originals and drafts. Deleting a collection removes only its membership, not artwork or prepared files. The administration API exposes approved versions at /api/collections/:id/assets; the independent authenticated consumer API is documented below. Settings → Artwork providers manages The Met enablement, conservative request budgets, usage statistics, connection tests and access cooldowns. Discovery previews pass through the local server; persistent cached searches, metadata and previews reduce upstream requests, including across restarts. Configure or clear the separate discovery cache in Settings (default 512 MiB, maximum 2048 MiB); clearing never removes saved artwork. Saved originals remain available if the provider is disabled. See the later provider, asset API and Docker deployment sections for implemented features; key management and HA integration remain future work.

### Catalog compatibility

`src/catalog.ts` reads the existing Python SQLite schema and content-addressed PNG/JPEG originals without creating or altering the catalog. It supports legacy catalogs with and without museum provenance, rejects protected paths and symlinks, and verifies the SHA-256 when reading an original. Use only a clean, stopped copy of a dedicated decorative artwork library; do not open a live database or a shared media root. Node's built-in `node:sqlite` is currently used to avoid adding a database dependency during migration; on Node 22 it may emit an experimental-feature warning. The compatibility reader remains read-only; the new writable library uses the same schema and independently validates imports with Sharp. Existing user catalog migration has not been tested. Offline compatibility tests use synthetic data.

## Legacy Python development preview (devl)

The development preview provides a gallery, a dedicated import workspace and a Discover view for The Met. Search public-domain museum images, preview them, and save originals to the persistent local library with provenance. Local PNG/JPEG import, SHA-256 deduplication and image validation are retained. Image preparation, collections, approval/export, Home Assistant and TV control are not implemented yet.

### Run locally

Python 3.13 recommended (tested with 3.13.5).

```sh
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements-dev.txt
python -m pytest -q
python -m uvicorn app:create_app --factory --host 127.0.0.1 --port 8000
```

Open http://127.0.0.1:8000. Choose Discover to search The Met or Import artwork to import a local decorative image and enter its title, artist, source and rights if known. Museum discovery requires internet access; the local library works offline. Discovery uses the v1.1 search endpoint and verifies isPublicDomain from each object record, with bounded paginated results. Museum object IDs and source URLs are recorded separately from the original hash. Unknown rights stay unknown. Identical bytes retain the first catalog entry. Originals and catalog are stored under `data/` by default. Set `FRAME_ART_LIBRARY` to a dedicated local directory outside the repository to customize storage. Do not configure a shared media root or a symlink; use a real, trusted local directory. Never import reminder artwork.

This prototype is for single-user loopback testing only. It has no authentication, network deployment support, or production-grade request limits. Do not expose it to the LAN or internet. Back up your library separately; do not commit images or the catalog. The original Stage 1 manifest/validator and sanitized integration contract have not yet been incorporated.

See [AGENTS.md](AGENTS.md), [architecture](docs/ARCHITECTURE.md) and [development steering](docs/DEVELOPMENT.md).

### Chicago provider

In Settings → Artwork providers, expand Art Institute of Chicago, save a contact email, then select Enable provider. Test connection explicitly, then select Chicago in Discover. No API key or account required. Chicago permits 843px previews and 1686px public-domain image downloads; the preparation studio can resize them for your display. Contact email is stored in the local database and sent in Chicago metadata API headers only. All cached data, artwork, collections and processing remain local.

### Cleveland provider

Expand Cleveland Museum of Art in Settings, select Enable provider, then test the connection and select Cleveland in Discover. No contact address, API key or account is required. The adapter verifies CC0 image eligibility, uses web JPEG previews and prefers print JPEG downloads within existing size limits. Artwork processing and storage remain local.

### Search multiple museums

Discover searches all enabled sources by default. Expand Search sources to select individual museums, then search. Each artwork identifies its source. Load more artwork appends new, interleaved results without reordering or replacing existing cards; cursors are tracked internally and exhausted sources are skipped. Retry incomplete sources recovers partial or failed pages without discarding previous results. Searches support up to eight registered sources, at most three adapters concurrently, and do not claim a global relevance ranking. All requests retain independent provider budgets and caches.

### Provider settings

Settings lists all sources and their last-known status in a compact overview. Expand a provider to enable or disable it, configure its contact if required, or test connectivity. Request limits, cache storage, usage statistics and API policy have separate expandable sections. Refresh status updates local counters without making museum requests. The cache overview is the sum of provider payload budgets, not actual SQLite disk usage.

### Approved asset hosting

Create read-only consumer tokens under Settings → External artwork access. The separate consumer service is disabled by default; run `FRAME_ART_ASSET_PORT=8081 npm start` to enable it on loopback. Use a trusted HTTPS reverse proxy for intended remote consumers. Administration has a separate private-network configuration. All approved derivatives are in scope, including approved personal imports. See [the v1 asset API contract](docs/ASSET-API.md) for pagination, filters, thumbnails, authentication and security limitations.

### Docker and trusted LAN deployment

Run `docker compose up --build -d --wait` from the TypeScript checkout. The default publishes only loopback ports 8080 and 8081, runs as a non-root user, and persists the library in a named volume. Dedicated bind-mounted storage, explicit LAN origins and optional local username/password authentication are available via configuration and Compose overlays. Consumer tokens remain mandatory. See [Docker deployment](docs/DEPLOYMENT.md) before opening private-network access. CI builds and smoke-tests AMD64 and ARM64 containers, then automatically publishes verified multi-platform GHCR images on pushes to the TypeScript preview, development and stable branches and eligible version tags. For image-only installation, download [deploy/compose.yaml](deploy/compose.yaml) as compose.yaml, run `docker compose pull` and `docker compose up -d --wait`. The default image is the `preview` channel; `devl` and `latest` become available after the TypeScript workflow reaches those branches. Anonymous pulls require public GHCR package visibility. No automatic deployment or public-internet access.

### Backup and restore

Use Settings → Backup and restore to create, verify and download portable library backups, or upload a backup and review collisions before merging it into the existing library. No command line is required. The app preserves current-only records, reuses identical image bytes and creates a pre-restore recovery backup. Keep downloaded copies outside the application volume. See [backup and restore](docs/BACKUP-RESTORE.md) for collision rules and limitations.
