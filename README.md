# Frame Art Manager

Local-first decorative artwork management for Samsung Frame TVs.

## Development preview (devl)

The first working slice imports explicitly selected decorative PNG/JPEG artwork, preserves originals byte-for-byte, records metadata and SHA-256 in SQLite, rejects damaged images, deduplicates exact matches and displays a persistent browser gallery. Import is local only; no museum API, image preparation, approval/export, Home Assistant or TV control is implemented yet.

### Run locally

Python 3.13 recommended (tested with 3.13.5).

```sh
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements-dev.txt
python -m pytest -q
python -m uvicorn app:create_app --factory --host 127.0.0.1 --port 8000
```

Open http://127.0.0.1:8000. Import a decorative image using the form and enter its title, artist, source and rights if known. Unknown rights stay unknown. Identical bytes retain the first catalog entry. Originals and catalog are stored under `data/` by default. Set `FRAME_ART_LIBRARY` to a dedicated local directory outside the repository to customize storage. Do not configure a shared media root or a symlink; use a real, trusted local directory. Never import reminder artwork.

This prototype is for single-user loopback testing only. It has no authentication, network deployment support, or production-grade request limits. Do not expose it to the LAN or internet. Back up your library separately; do not commit images or the catalog. The original Stage 1 manifest/validator and sanitized integration contract have not yet been incorporated.

See [AGENTS.md](AGENTS.md), [architecture](docs/ARCHITECTURE.md) and [development steering](docs/DEVELOPMENT.md).
