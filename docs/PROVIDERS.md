# Provider configuration and responsible API usage

Accepted product requirements; implementation follows the initial artwork preparation milestone. This document is not a claim that these providers or controls already exist.

## Settings > Artwork providers

List supported built-in providers with display name, enabled state, connection status, authentication type, registration link (when required), API documentation, usage policy/terms and image rights policy. Show provider-published numeric limits and units when verified, scope (key, IP, account, endpoint), review date and a link to the authoritative source; distinguish hard limits from courtesy guidance. If no limit is found, state "not published / not verified", never "unlimited". New providers are disabled until the user opts in; preserve existing Met behavior at migration and let users disable it. Disabled providers make no requests and their saved artwork stays available. Discover searches only selected, enabled, configured providers. A connection test is explicit, bounded and charged against the same budget.

For key-based providers, users register with the institution and enter, replace or remove their own credentials in settings. No shared project key, no automatic account creation, no credential rotation to evade quota. Store secrets server-side, encrypted at rest with a separately managed key or supplied through a Docker secret/environment reference. Never return secrets in GET responses, bundle them in browser code, log them, expose them in URLs visible to clients, or include them in ordinary exports. Mask configured values; show only configured status. Provider requests use fixed trusted HTTPS endpoints. Remote settings access requires administrator authentication; keep current loopback-only preview until network access is secured.

## Request budget policy

Enforce provider-specific request budgets centrally on the backend before all outbound requests (search, metadata, validation, pagination, thumbnails, full images, retries). Provider clients cannot bypass this policy. Count each actual upstream request; use a shared per-provider limiter across users, browser tabs and jobs, with additional global resource limits. Proxy/cache provider previews where permitted so browser requests cannot bypass the budget. Respect distinct API and image delivery restrictions; no assumption that the metadata API limit authorizes the same image download rate. No polling or bulk indexing by default. Persist counters for long quota windows and coordinate across replicas if multi-instance deployment is supported.

Use a conservative application ceiling below every verified upstream limit for the applicable scope, and a lower configurable default if appropriate. Users may lower limits, never raise them beyond the app ceiling. Apply the most restrictive of provider terms, app ceiling, user setting and upstream response headers. For unknown limits, start with a conservative one-at-a-time budget and review policies before enabling. Do not represent these chosen defaults as provider limits or assume they guarantee access. Reserve quota before sending; avoid bursts, limit queues and concurrency, use cancellation/timeouts and provide a clear status when exhausted. Respect Retry-After and reset times on 429; pause on 403 instead of retrying or evading restrictions; bounded backoff with jitter for transient failures only. Do not auto-fan-out through unbounded pages or providers. Honor provider caching restrictions and rights changes; reverify rights at import. Default to open-access artwork. A future opt-in personal-use mode may retrieve additional artwork only when the specific provider authorizes automated retrieval and the intended preparation/private display; retain attribution and license restrictions. Do not broaden the existing Met API CC0 filter or treat private display as blanket permission to download. Manual imports can record unknown rights and do not require ownership proof. Cache search/metadata and permitted previews, coalesce identical in-flight requests, deduplicate originals, and prefer local assets. No live API calls for ordinary CI.

## Initial policy examples (reviewed 2026-11-29)

These are design defaults to validate during implementation, not active limits. Document limits per endpoint and account tier at provider onboarding.

| Provider | Published metadata guidance | Proposed app default / ceiling | Documentation |
|---|---|---|---|
| The Met | 80 requests/sec; no key | 2 requests/sec, concurrency 2; also cap 120/min and 1000/day | https://metmuseum.github.io/#access-to-the-api |
| Art Institute of Chicago | 60 requests/min anonymously; no key | 30/min, concurrency 1; minimum 2 seconds between requests | https://api.artic.edu/docs/#authentication |
| Cleveland Museum of Art | No numeric request rate identified in API docs | Provisional 30/min, concurrency 1 | https://openaccess-api.clevelandart.org/ |
| Rijksmuseum | No numeric request rate identified in Search API docs; no key for Search | Provisional 30/min, concurrency 1 | https://data.rijksmuseum.nl/docs/search/ |
| Smithsonian | Own API key required; account-specific quota to verify | Do not enable until applicable quotas are recorded; conservative limits below them | https://www.si.edu/openaccess/devtools |

For image requests use a separate conservative one-at-a-time queue, with provider-specific timing/byte limits verified at onboarding and applied in addition to any shared upstream quota. Chicago asks applications to identify themselves using AIC-User-Agent with project name/contact. Review the published rules for each API and image host before release. Additional source candidates include National Gallery of Art, Getty, Paris Musées, Wikimedia Commons and Europeana; do not advertise support until their policies and rights checks are implemented.

## Usage UI

Show enabled status, documentation and terms links, policy review date, authentication/registration controls, provider quota vs app ceiling vs user budget, request usage for applicable windows, cache hits, download count/bytes, queue and cooldown state, next available time and last successful connection. Never show unverified remaining upstream quota as a measured fact. Show actual locally counted traffic and label estimates clearly. Settings controls must enforce limits server-side even if edited requests bypass the UI.

## Implementation sequence and acceptance

After initial studio, introduce a provider registry and normalized interface (search, metadata, rights, preview, download), generic provider-scoped provenance and migration of existing Met records without losing originals. Build settings, secret management, limiter and cache around Met first. Test enabled/disabled routing, limits under concurrency, cancellation, retry/reset behavior, cache coalescing, credential redaction, safe URLs, permissions and rights checks with offline fixtures and controlled clocks. Add Chicago, then Cleveland; expand only once each provider meets these acceptance criteria. Do not require other providers or HA to use the local library.
