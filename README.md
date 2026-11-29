# Frame Art Manager

Local-first decorative artwork management for Samsung Frame TVs.

## Development preview (devl)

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
