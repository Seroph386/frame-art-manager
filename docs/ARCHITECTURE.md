# Frame Art Manager architecture

## Scope

An open-source, local-first application for discovering, importing, preparing, cataloging and publishing decorative artwork for Samsung Frame TVs. Home Assistant is an optional publishing and control destination, not the application runtime. Infrastructure testing is separate from application development.

## Components

- TypeScript on Node.js for the backend and source adapters, initially using native Fetch with bounded responses and injectable transport.
- Fastify API, React/Vite frontend and Sharp/libvips image validation are implemented in the migration preview. The new writable library is separate from the legacy library by default. Full image preparation and export are future increments.
- SQLite catalog and configurable filesystem storage for originals and derivatives. Preserve originals and record attribution, license, hashes and provenance.
- Museum discovery (Met Open Access initially), generated artwork and explicit personal imports.
- Review and approval before export or publishing. Support crop-to-fill and preserve-composition options. Prefer 3840x2160, minimum 1920x1080 for full-screen 16:9 derivatives.
- Optional Home Assistant adapter with configurable targets, independent per-TV upload identifiers and explicit publishing actions.

## Safety boundaries

Existing household reminder artwork and automations are not managed by this project. Never traverse, import, validate, publish into or modify a `bins` directory. Do not import existing reminder artwork even if stored elsewhere. Publish only approved artwork into a dedicated configured destination, never a shared parent directory. Never delete existing TV artwork automatically. Selection must avoid interrupting active viewing; uploads may wake a powered-off TV and need explicit approval. No live operations are performed by default.

## Development

`devl` is the development branch; `main` is for reviewed releases. Keep runtime libraries, databases, credentials, household configuration and actual artwork out of source control. Tests must run without Home Assistant or a TV. Integration tests are separately authorized. No automatic infrastructure deployment is enabled initially.

## Migration and verification

The TypeScript migration starts with the museum adapter. Keep the Python preview intact until feature parity and existing catalog compatibility have been verified. GitHub Actions runs offline unit tests on Node 22 and 24 for pushes and pull requests. Live museum smoke tests are separate from CI and never call Home Assistant or televisions.

## First milestone

A locally runnable gallery with import, validation, preparation, review and export. Museum search and direct publishing are subsequent increments. The original Stage 1 validator is a baseline, not a production-ready security boundary.
