# Approved asset API (v1)

Frame Art Manager serves approved display-ready JPEGs and collection manifests to trusted local consumers. The asset service is independent of the administration UI. It does not implement TV control, scheduling, HA upload or device-specific content IDs.

## Enable and secure transport

The default application remains loopback-only and the asset listener is **off**. Start with a distinct port:

```sh
FRAME_ART_ASSET_PORT=8081 npm start
```

Administration remains on 127.0.0.1:8080 (or PORT); the separate asset origin binds 127.0.0.1:8081. For remote access, terminate HTTPS in a trusted reverse proxy running on the same host, forwarding only to the asset listener. Use a trusted certificate, restrict access to intended LAN/VPN clients, keep the backend port private, preserve Authorization, disable shared/proxy caching and avoid logging credentials or query strings. Do not expose or proxy the administration port. Do not use plaintext bearer tokens across the LAN. Docker/network namespace packaging and integrated remote TLS deployment are separate milestones. This release does not bind directly to a LAN address.

In Settings → External artwork access, create a named token. Copy it once into the consumer's secret storage. Tokens are independent, random 256-bit bearer credentials stored as SHA-256 digests in the local catalog; list responses never expose token strings or digests. Revoke the named token to deny subsequent requests. Tokens do not expire automatically; rotation is create a replacement, update the client, revoke the old one. Maximum 50 active tokens; overview includes all active and up to 100 total recent records.

**Scope:** each token can read all currently approved derivatives and ready collections, including approved personal artwork. Approval is the publication boundary when the asset service is enabled. Existing approvals are not reset. Review approved artwork before enabling the service. Collection-specific token scopes are not implemented. Downloaded copies cannot be remotely recalled; revocation applies to subsequent requests, not bytes already sent.

## API contract

Every consumer request requires Authorization: Bearer TOKEN. Never put tokens in URLs. GET only; no cross-origin browser requests, no cookies or CORS. JSON lists are paginated in stable ID order with `items` and `nextCursor` (null at the end). Default limit 30, maximum 100. Pass the returned cursor with the same filters; the live library is not a snapshot and new/removed approvals may change listings during traversal. All responses use private/no-store caching.

| Method and path | Purpose |
|---|---|
| GET /api/v1/collections | Collections with at least one approved derivative; distinct approved artwork count and approved variant count |
| GET /api/v1/assets | All approved derivatives |
| GET /api/v1/collections/:id/assets | Approved derivatives in a collection (empty for a collection without eligible assets) |
| GET /api/v1/assets/:id | Approved derivative metadata |
| GET /api/v1/assets/:id/image | Original prepared JPEG bytes, verified against stored SHA-256 and byte length |
| GET /api/v1/assets/:id/thumbnail | JPEG thumbnail up to 512×512, generated from the verified approved derivative without enlargement |

Asset metadata includes stable derivative and artwork IDs, title, artist, source, license, dimensions, media type, byte count, SHA-256, approval, recipe format version, resolution-derived profile, creation date and relative download/thumbnail paths. No raw filesystem paths, original bytes, draft records, tokens, provider contact addresses or TV identifiers. A consumer can select variants by dimensions or profile rather than overweight artwork with multiple approved versions. Profile is inferred from output dimensions: landscape-4k, landscape-hd, portrait-hd, digital-frame, or custom. It is not a persistent user-defined profile ID. Filter by `profile`, `width`, `height`, `collection`, `limit` and `cursor` on the asset list; collection-specific list accepts the same filters except collection. Collection list accepts limit and cursor only. Unknown/conflicting filters return 400. A valid but nonexistent collection filter yields an empty list.

Example local smoke check (use a trusted shell, never commit the token):

```sh
read -rs 'FAM_TOKEN?Asset token: ' # zsh on macOS
echo
curl --fail --silent --show-error -H "Authorization: Bearer $FAM_TOKEN" \
  'http://127.0.0.1:8081/api/v1/assets?profile=landscape-4k&limit=10'
unset FAM_TOKEN
```

Use HTTPS for remote requests. Resolve relative asset paths against the consumer origin, not the administration origin. Validate image length and SHA-256 against metadata before staging for a display. Do not send credentials to other hosts.

## Bounds and errors

The consumer listener only registers the six GET routes above. Invalid or revoked bearer credentials return 401; unsupported methods 405, unknown paths or unapproved assets 404. Integrity errors return generic 500 without paths. Global fixed-window request budget 120/minute including failed authentication; at most eight simultaneous accepted responses and two thumbnail render jobs. 429 includes Retry-After. This is a single-instance LAN-oriented limiter, not a public-internet security perimeter. Use proxy connection/request bounds in addition. Thumbnail rendering rechecks both approval and token before sending. No automatic upstream museum requests occur during retrieval.

The local administration API has GET /api/asset-tokens, POST /api/asset-tokens with a name (returns the token once), DELETE /api/asset-tokens/:id to revoke. These routes do not exist on the consumer listener. The current local administration UI is intended for trusted loopback users, not LAN exposure.

## Validation and remaining work

Offline tests exercise token persistence, hash-only storage, authorization, origin restrictions, route isolation, bounded pagination, profile filters, approved collection visibility, original/draft exclusion, image integrity, thumbnail size, revocation and request limits. Network proxy/TLS setup, browser validation, Docker packaging, backup/restore and HA consumer integration require separate validation. No live HA or TV changes.
