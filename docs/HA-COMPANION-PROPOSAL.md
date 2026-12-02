# Proposed architecture: Home Assistant artwork companion

Status: device-independent curation and retrieval boundary adopted; the authenticated read-only asset API is implemented ([contract](ASSET-API.md)); HA-side delivery and shared storage exports remain proposed. This does not authorize deployment, Home Assistant configuration changes or device calls.

## Responsibility boundary

Frame Art Manager owns discovery, imports, immutable originals, image preparation, attribution, collections, approval, thumbnails and hosting approved display assets. Home Assistant owns schedules, scenes, presence, device state, selection and per-device execution through its respective integrations. SamsungTV Smart is the first consumer to validate; other art TVs, digital frames, e-ink devices and direct clients can consume the same prepared asset library, subject to their integration capabilities. Do not implement competing device protocols, a device-specific upload manager or an independent scheduling engine. Do not require HA for local library use.

## Delivery options

1. Shared storage/export (initial compatibility target): export only explicitly approved derivatives into a dedicated directory, with stable opaque IDs, collection memberships and manifest metadata. HA can mount that directory using its supported network media storage or a container volume. Use a read-only share on the HA side where supported; never mount the entire writable catalog, originals or a shared parent directory. Map the app and HA filesystem paths explicitly. SQLite remains on local app storage. The existing SamsungTV Smart art_upload and art_upload_batch services accept HA-local file/folder paths, not arbitrary remote URLs. HA folder/gallery compatibility and permission requirements must be verified against the installed version. Native HA media browsing does not by itself establish that the Samsung gallery can render authenticated remote thumbnails.
2. Optional thin HA adapter (preferred long-term UX if needed): read a versioned paginated manifest and authenticated thumbnails from the app, expose a media source and/or a gallery-compatible sensor, and make the selected asset available for existing HA automations or device services to consume. Download only a chosen approved derivative to a dedicated staging folder, check declared size, SHA-256 and format, then pass the HA-local path. A documented authenticated multipart upload endpoint also exists in the upstream integration; validate its installed schema, response and show/wake behavior before relying on it. Do not expose personal images via unauthenticated /local paths. Do not assume a URL in a gallery entry is a valid upload file path. Avoid requiring a bespoke card if the existing card can be adapted.

Use the existing HA integration for uploaded artwork inventory, content IDs and current display. An artwork or derivative ID is not a TV content ID. Any device content-ID mapping belongs to the consumer, not the core catalog. If needed in HA-side glue, key it by HA instance, target and derivative ID; reconcile missing IDs without automatic deletes. Upload may wake a TV, even with show disabled on some versions; unattended uploads require explicit policy and capability validation. Selection should prefer non-waking behavior when supported.

## Proposed asset contract

- Stable artwork ID and distinct content-addressed derivative ID; record source, attribution, license, profile, dimensions, media type, byte size, SHA-256, approval state and collection membership.
- Versioned, bounded/paginated read-only manifest and thumbnail/approved-asset endpoints; no raw filesystem paths, secrets or TV identifiers in public metadata.
- Explicit export/approval action, no implicit publication on import. Preserve originals exactly; generate display derivatives according to generic output profiles (initially baseline sRGB JPEG) and small thumbnails separately. Profiles may specify arbitrary supported dimensions, orientation, fit and color mode; do not encode vendor protocol details.
- Service authentication, network bind/access controls, request limits, persistent volumes and HTTPS/reverse proxy guidance before exposing any network service. Read-only HA credentials must not authorize imports, writes or approvals. Keep local-only default until remote-access security is tested.
- No access to excluded reminder artwork or paths; no changes to existing automations, and no automatic deletion of TV content.

## Delivery sequence

1. Studio: crop-to-fill or preserve composition, resolution and quality preview, approved derivative generation and tests for byte preservation, dimensions and protected paths.
2. Collections: metadata and multi-collection membership; approval and stable export/manifest layout. Test deterministic export, rejected unapproved assets and integrity.
3. Authenticated approved asset API (implemented), then container packaging and secure LAN access; separate app data and approved export mounts; Docker build tests and CI security checks.
4. Read-only HA access proof using a synthetic approved decorative image, then explicitly authorized single-TV upload through the existing integration. Compare shared storage vs authenticated multipart with the actual installed release; verify no unrelated automation changes.
5. Optional HA adapter with config flow, authenticated media access and cached metadata, only if existing storage/gallery features do not provide an adequate experience. Mock offline; live tests separate.

## Upstream references

- https://github.com/TheFab21/ha-samsungtv-smart
- https://github.com/TheFab21/ha-samsungtv-smart/blob/master/Frame_Art_Gallery.md
- https://github.com/TheFab21/ha-samsungtv-smart/blob/master/Frame_Art_Automations.md
- https://www.home-assistant.io/common-tasks/os/#network-storage
- https://contributors.home-assistant.io/core/integrations/media-source/

These are upstream capabilities, not an assertion that every feature is available in an installed version.
