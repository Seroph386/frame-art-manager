# Frame Art Manager architecture

## Scope

An open-source, local-first application for discovering, importing, preparing, cataloging and publishing decorative artwork for Samsung Frame TVs. Home Assistant is an optional publishing and control destination, not the application runtime. Infrastructure testing is separate from application development.

## Components

- Python image processing and source adapters, with Pillow for full decoding and color management.
- FastAPI application and a browser-based gallery; frontend technology can evolve independently.
- SQLite catalog and configurable filesystem storage for originals and derivatives. Preserve originals and record attribution, license, hashes and provenance.
- Museum discovery (Met Open Access initially), generated artwork and explicit personal imports.
- Review and approval before export or publishing. Support crop-to-fill and preserve-composition options. Prefer 3840x2160, minimum 1920x1080 for full-screen 16:9 derivatives.
- Optional Home Assistant adapter with configurable targets, independent per-TV upload identifiers and explicit publishing actions.

## Safety boundaries

Existing household reminder artwork and automations are not managed by this project. Never traverse, import, validate, publish into or modify a `bins` directory. Do not import existing reminder artwork even if stored elsewhere. Publish only approved artwork into a dedicated configured destination, never a shared parent directory. Never delete existing TV artwork automatically. Selection must avoid interrupting active viewing; uploads may wake a powered-off TV and need explicit approval. No live operations are performed by default.

## Development

`devl` is the development branch; `main` is for reviewed releases. Keep runtime libraries, databases, credentials, household configuration and actual artwork out of source control. Tests must run without Home Assistant or a TV. Integration tests are separately authorized. No automatic infrastructure deployment is enabled initially.

## First milestone

A locally runnable gallery with import, validation, preparation, review and export. Museum search and direct publishing are subsequent increments. The original Stage 1 validator is a baseline, not a production-ready security boundary.
