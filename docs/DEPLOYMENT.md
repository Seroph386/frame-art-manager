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

To move an existing development library, stop the source application first and back up its dedicated library directory. Copy the entire dedicated library, including catalog, originals, prepared derivatives and configuration, to the new dedicated location; do not copy unrelated media. Preserve the existing library until verification succeeds. This is a manual cold-copy procedure, not an implemented backup/restore workflow. Only one application instance may write a library. Database migrations are additive in this preview, but keep a pre-upgrade backup before changing versions.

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

CI builds and exercises the Compose deployment using an isolated synthetic library. On an explicitly initiated CI workflow_dispatch on an allowed development/release branch, successful checks gate a GHCR preview publish tagged sha-FULL_COMMIT_SHA. No automatic publication on pushes, no mutable latest tag and no deployment automation. GHCR package permissions/visibility and the publishing path must be validated separately; no image publication is claimed from ordinary CI.

To run a published image, set FRAME_ART_IMAGE to the desired GHCR commit tag, pull it, and use docker compose up -d --no-build --wait (with the same overlays). For local builds, pull the desired source revision and run docker compose up --build -d --wait. Always back up the dedicated library before upgrading; do not remove the volume or automatically downgrade the database. Inspect docker compose logs and health before retiring the previous version.

No HA integration, live device actions, remote TLS proxy configuration or deployment to actual infrastructure are performed by these packaging steps. Backup/restore, real LAN access and proxy validation remain required before stable deployment.
