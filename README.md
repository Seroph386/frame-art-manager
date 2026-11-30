# Frame Art Manager

Local-first decorative artwork management for Samsung Frame TVs.

## TypeScript migration preview

The new TypeScript museum adapter is runnable on Node 22.16+ (Node 24 LTS recommended). The existing Python gallery is retained until migration parity is established. No npm dependencies are needed for this first increment.

```sh
npm test
npm run met:smoke -- Monet
npm run met:smoke -- Monet --pages 5
npm run met:smoke -- "Claude Monet" --page 2 --pages 1
```

[GitHub Actions](https://github.com/Seroph386/frame-art-manager/actions) runs the offline unit tests on Node 22 and 24 on pushes and pull requests. The optional smoke command makes real public museum requests, writes no files and is not part of normal CI. The smoke command reports raw matches, inspected records, eligible artwork, individual exclusion reasons and request failures. It skips up to three empty raw pages by default (configurable from one to five), stops at the first page with eligible images or request failures, and prints the next raw page if available. `--page` is one-based. An empty result does not imply that all search matches lack images. Rights must explicitly be public domain and the primary image must be on the allowed HTTPS museum host. The TypeScript web application is not yet implemented.

### Catalog compatibility

`src/catalog.ts` reads the existing Python SQLite schema and content-addressed PNG/JPEG originals without creating or altering the catalog. It supports legacy catalogs with and without museum provenance, rejects protected paths and symlinks, and verifies the SHA-256 when reading an original. Use only a clean, stopped copy of a dedicated decorative artwork library; do not open a live database or a shared media root. Node's built-in `node:sqlite` is currently used to avoid adding a database dependency during migration; on Node 22 it may emit an experimental-feature warning. The new catalog is read-only; import and image decoding are not yet ported. Offline compatibility tests use synthetic data.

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
