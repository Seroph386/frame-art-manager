# Docker deployment (LAN-first preview)

Frame Art Manager is intended for a private trusted network. No external account, hosted backend, public DNS or internet ingress is required. The default Compose deployment publishes only loopback ports. Do not expose the application to the internet or forward router ports.

## Local container test

From a checkout of the TypeScript branch:

```sh
docker compose up --build -d --wait
docker compose ps
```

Open http://localhost:8080. The read-only asset API is on http://127.0.0.1:8081 and always requires a consumer bearer token. The Compose example explicitly enables this service; native npm startup leaves it disabled unless FRAME_ART_ASSET_PORT is set. Both host ports are loopback-only by default.

The multi-stage Node 24 Debian build installs locked dependencies, builds the browser bundle, prunes dev dependencies and runs as UID/GID 1000 with a read-only root filesystem, dropped capabilities, no-new-privileges and a writable /data volume. Health checks query /healthz on the administration listener; only a minimal status is returned without authentication. The build context is allowlisted to source and package files. No artwork or runtime databases are included. The base image is a mutable Node 24 Debian tag, not a pinned image digest; container CI verifies the current build.

## Persistent library

Default: named Docker volume mounted at /data. Never use docker compose down -v on a library you want to retain.

For an existing dedicated host directory, set FRAME_ART_LIBRARY_HOST_PATH in .env and run with the optional overlay:

```sh
docker compose -f compose.yaml -f compose.bind.yaml up --build -d --wait
```

The directory must already exist, be writable by UID 1000, and be dedicated only to this application. Verify the exact host path before mounting: never use a shared media parent or a protected reminder directory. The app sees /data, not the host-side mount source. Do not mount the entire host, the Docker socket or existing HA storage. Do not change ownership of unrelated directories.

Prefer the implemented UI portable backup and restore workflow for migration between installations. See [backup and restore](BACKUP-RESTORE.md). Freeze writes on the source while migrating, download and verify a portable archive, restore into a separate empty destination library, and retain the source unchanged until validation succeeds. Re-enter provider API keys separately; caches and credentials are intentionally excluded. Only one application instance may write a library. Database migrations are additive in this preview, but keep a pre-upgrade backup before changing versions.

## Trusted LAN mode (no login)

Native npm startup defaults to 127.0.0.1. In Docker, Compose explicitly binds the processes to 0.0.0.0 inside the container, then controls host exposure using published port bindings.

For direct administration on a trusted private LAN, copy .env.example to .env and set, for example:

```dotenv
FRAME_ART_HOST_BIND=192.168.1.20
FRAME_ART_ADMIN_PORT=8080
FRAME_ART_ADMIN_ORIGINS=http://192.168.1.20:8080
```

Use your own private address. Keep the asset port loopback-only unless a trusted proxy needs to reach it. Exact external browser origins must be configured; include the actual scheme, hostname and non-default port, no trailing slash or wildcard. Changing a published port requires changing the corresponding origin. Host/origin checks prevent ordinary browser cross-origin access and DNS rebinding; they are not client IP authorization. Anyone who can reach the trusted-mode administration interface can manage the entire library and create consumer tokens. Restrict exposure using the host/network firewall and VLAN or VPN policies; Docker port publishing may bypass some host firewall rules. Do not expose either port to guests or the public internet.

For an existing internal reverse proxy, configure private routing and TLS there, forward the original Host and Authorization headers, and configure FRAME_ART_ADMIN_ORIGINS=https://art.example.org (replace with your own private hostname). Do not rewrite Host to localhost. Network routing depends on whether the proxy shares the host/container network. Keep backend ports unreachable to other clients whenever possible. No forwarded-header trust is enabled in the app. Mutating requests using a non-loopback Host must carry a matching Origin header; direct CLI clients must set that header explicitly. No CORS or public access is enabled.

## Optional local administration login

Set FRAME_ART_ADMIN_USER and FRAME_ART_ADMIN_PASSWORD_PATH in .env and use the optional overlay:

```sh
docker compose -f compose.yaml -f compose.auth.yaml up --build -d --wait
```

Combine with compose.bind.yaml when using host storage. The password file must contain a strong password (12–1024 characters), optionally followed by a newline, and be readable by container UID 1000. Keep the source file private, outside the repository. Docker Compose mounts it as a secret; the password itself is not stored in environment variables, catalog or source code. The process uses an in-memory SHA-256 digest and constant-time comparison; no account database. Change the file and recreate the service to rotate credentials. The browser prompts for HTTP Basic authentication; this is deliberately simple single-admin access, not multi-user sessions or SSO. Browsers can retain Basic credentials until closed; no in-app logout. 30 failed attempts per rolling fixed minute trigger a temporary global lockout. HTTPS is required for configured non-loopback authenticated origins. The proxy must terminate trusted HTTPS and keep the backend private; do not transmit credentials over plaintext LAN links. Loopback HTTP is allowed for local testing. If no username/password file is configured, no login is required.

The asset API remains independently authenticated in both modes; administration credentials do not authorize consumer access and consumer tokens do not authorize the authenticated admin. Use HTTPS for bearer tokens on any remote network. See [asset API](ASSET-API.md).

## Images and upgrades

CI builds and smoke-tests Linux AMD64 and ARM64 on native runners, then transfers the exact tested images to the publication job. Unit tests, strict TypeScript checks, frontend builds and dependency audits must all pass. Pull requests and feature branches never publish. Successful pushes (including merges) and manual dispatches on eligible branches publish to GHCR:

| Source | Channel |
| --- | --- |
| migration/typescript | preview |
| devl (once TypeScript is merged) | devl |
| main (once TypeScript is merged) | latest |
| vMAJOR.MINOR.PATCH tag matching package.json | MAJOR.MINOR.PATCH |

Every publication also produces sha-FULL_COMMIT_SHA (multi-platform) and architecture-specific sha-FULL_COMMIT_SHA-amd64 / -arm64 tags. Moving channels can change; pin a registry digest for exact reproducibility. A rerun may rebuild a commit against updated base images. Release tags must match the application version. Publication does not deploy or restart any host.

### Install without a source checkout

Download [deploy/compose.yaml](../deploy/compose.yaml) to a dedicated directory on your Docker host as compose.yaml. It contains no build instruction, uses a persistent named volume, and defaults to the preview channel while TypeScript is in migration. For devl, latest, a version or a commit tag, set FRAME_ART_IMAGE to the corresponding ghcr.io/seroph386/frame-art-manager image in .env. Use latest only after the first stable main publication.

```sh
docker compose pull
docker compose up -d --wait
docker compose ps
```

Open http://localhost:8080 (or use an SSH tunnel from a remote browser). The asset API remains token-protected. Existing bind/auth/Smithsonian overlays can be downloaded separately and used with this file; follow the earlier sections for exact origins and secret files. Do not use the source-build Compose file for image-only installation.

GHCR initially creates new packages with private visibility. The repository/package owner must set the package visibility to Public in its GitHub package settings for anonymous pulls. Until then, authorized users can authenticate with a package-read credential. A public repository alone does not guarantee a public package.

Before upgrading, create and download a verified UI backup, record the current image digest, change FRAME_ART_IMAGE if desired, then run docker compose pull and docker compose up -d --wait. Do not remove the library volume. Rollback to an older image is appropriate only if the library schema is compatible; otherwise restore a known-good pre-upgrade backup into a separate fresh library running the previous image. Inspect health and logs. Local source builds remain supported using the root Compose file and docker compose up --build -d --wait.

No HA integration, live device actions, remote TLS proxy configuration or deployment to actual infrastructure are performed by these packaging steps. Real LAN access and proxy validation remain required before stable deployment.

## Permanent private-server rollout

Use an isolated Compose project and a dedicated host-backed local filesystem (not a network share for the SQLite databases). Pin the source to an explicitly reviewed commit with passing CI. First check port availability, UID 1000 access and disk capacity for the library, downloaded archive, imported bundle and recovery backup. Do not reuse any existing project or nonempty storage directory without reviewing its contents and ownership separately. Create only new app-owned directories. Keep the default loopback bindings for first boot; access the administration UI using SSH local forwarding, for example `ssh -N -L 18080:127.0.0.1:18080 user@server` with a matching local published port and origin. The asset service stays loopback-only until a consumer is explicitly authorized. Use `docker compose -p frame-art-manager -f compose.yaml -f compose.bind.yaml` consistently for configuration, startup, inspection and upgrades. Never remove the library volume or recursively change permissions on a shared parent.

1. Verify and download the source portable backup; retain a separate copy and stop edits during migration. Record original, prepared and collection counts. No consumer credentials need to be restored for an initial deployment.
2. Start the pinned build with a fresh dedicated bind mount. Confirm healthy status, actual mount source and loopback-only port bindings. Confirm the gallery is empty before restoring.
3. Upload and verify the archive through the destination UI, review collisions, restore and compare counts, original/approved images, collection memberships and provider configuration. Restore provider secrets manually. Verify persistence after a container restart. Keep the old instance and archive available until acceptance; if the destination fails, stop only the destination and resume the source.
4. After local acceptance, configure an internal DNS record and trusted HTTPS reverse proxy. Prefer a dedicated shared proxy network with backend exposure restricted to the proxy; exact network topology, TLS and firewall rules must be verified on the host. Preserve Host and Origin headers, configure exact administration origins, and verify backup upload size/timeouts. Do not add public DNS or public ingress. Enable optional admin authentication for any network that is not restricted to trusted administrators.
5. Validate the independently authenticated asset API and only then authorize a downstream consumer. No device integration or automatic deployment is part of this rollout.

Record the deployed commit and use explicit, backup-first upgrades. Avoid automatic deployment from moving development branches. Treat portable backups as private files and maintain independent copies; provider credentials, proxy configuration and deployment secrets require separate recovery arrangements.
