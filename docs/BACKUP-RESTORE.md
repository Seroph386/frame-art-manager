# Backup and restore

All routine backup and recovery operations are available in **Settings → Backup and restore**. No shell or command-line tool is required. This workflow operates on the configured dedicated artwork library only, never on shared media or other applications.

## Create a backup

1. Finish other library operations and open Backup and restore.
2. Select Create backup. The app snapshots the SQLite catalog, then copies and checks catalog-referenced artwork files. It does not copy the live SQLite file directly or scan arbitrary media directories.
3. Verify checks the catalog integrity, foreign keys, manifest, sizes and SHA-256 checksums again.
4. Download saves a portable .fam-backup file on the device running the browser. Keep an independent copy away from the artwork server.

Backups are stored in a managed backups directory inside the dedicated library volume. This is convenient for recovery but is not protection against volume loss until a copy has been downloaded elsewhere. A backup includes original bytes, prepared versions (approved and drafts), collection records and membership, artwork metadata, source provenance, provider settings/contact addresses, policy revisions, request accounting and access-token records (digests, not bearer strings). Cache capacity settings are included; cached museum responses are excluded. Unreferenced artwork files and other arbitrary files are not included. Existing backup directories are not recursively backed up. Environment variables, Compose configuration, password files, app-managed provider credential files, separately mounted provider API key files and proxy settings are not included and must be maintained separately. Archives are not encrypted or digitally signed. Treat them as private data and only import backups you trust.

## Restore into an existing or new library

1. Select Upload and verify to import a .fam-backup from the browser, or select a backup already in the list. Upload does not change the live catalog.
2. Select Review restore. The application checks file integrity and compares the incoming catalog against the current library.
3. Review all collisions. Choose Keep current or Use backup for each, or apply a choice to all. For matching collection IDs, Merge memberships combines both membership sets while retaining current name and description. Identical items need no decision. Current-only items are preserved; new backup items are imported.
4. Optionally enable restoration of access tokens missing from the current library. This is off by default.
5. Select Restore library and confirm. The app first creates a separate recovery backup of the current library, then merges the reviewed records and verified images. A changed plan must be reviewed again. The library and settings are refreshed after success.

Collision rules:

| Collision | Resolution |
|---|---|
| Same original hash, different metadata | Choose current or backup title, artist, source and rights; reuse the original bytes |
| Same prepared version, different approval or details | Choose current or backup record; identical prepared bytes are reused |
| Same collection ID, changed metadata or membership | Choose current or backup collection record and its complete membership, or Merge memberships to preserve current metadata and union both membership sets; artwork itself is not deleted |
| Different collection IDs with the same name | Keep both IDs and their memberships; choose which retains the original name, rename the other with a unique suffix |
| Provider settings/contact/cache preference | Choose current or backup values; retain stricter access pauses and cooldowns, preserve recent usage accounting |
| Same museum object associated with different provenance | Choose the association to retain; both artwork originals remain |
| Same access token record | Choose the record's display name; revocation in either catalog always wins |

A hash or immutable identity mismatch is an integrity error, not an ordinary metadata collision. Existing files are never overwritten. A damaged current library that cannot produce a verified recovery backup is refused; use a fresh dedicated library instance for disaster recovery and upload the known-good backup there. No automatic deletion, complete replacement, or destructive rollback is provided. A recovery backup is an independent recoverable snapshot; restoring it into the merged library is another merge, not an undo of all newly imported items. Restoring missing tokens can reactivate credentials that were removed after the backup was taken; leave unchecked unless intentionally migrating or recovering trusted clients. Review approval state before re-enabling remote consumers.

## Format and limits

The portable format is a versioned application-specific .fam-backup file: FAMBACK1 magic, 4-byte big-endian manifest size, JSON manifest, then listed files in order. The manifest contains relative allowlisted paths, byte counts, SHA-256 checksums, creation time and cache preferences. Import streams bounded chunks and checks each file before accepting the bundle. No archive entry may contain an arbitrary path, symlink or protected directory. SQLite integrity and catalog-to-file correspondence are checked. Checksums detect corruption, not authenticity; this is intended for backups produced by the application, not arbitrary third-party databases.

Current limits: 100 GiB portable archive, 32 MiB manifest, 1 GiB catalog, 100,000 entries and existing original/prepared image byte limits. Backups require a compatible current catalog schema and provider policy version; unknown schema tables or unsupported provider settings are rejected. Future schema revisions must add explicit compatibility handling. Reverse proxies may need larger upload limits and timeouts for backup transfers; use trusted local access and avoid exposing the administration port publicly. The consumer API has no backup routes.

Backup/restore currently performs catalog snapshots, integrity checks and file copies synchronously to maintain consistency with a single live library writer; large libraries may temporarily block other requests. Use a quiet period and ensure adequate free space for the backup, incoming archive files and the pre-restore recovery point. Upload and download stream file data rather than buffering an entire backup. Incomplete operations may leave unlisted partial bundle directories or unreferenced content-addressed files after interruption; no automatic cleanup/retention policy yet. Catalog and cache changes are transactionally applied using the default SQLite rollback journal configuration. Existing files are not deleted. Do not run multiple writer processes or manually modify the library during backup/restore.

Tests cover synthetic original/draft/approved asset round trips, cache preferences, tokens, collision decisions, pre-restore recovery points, stale plans, corrupt/truncated uploads and administration/consumer API separation. Real browser validation and migration of your actual library remain separate.
