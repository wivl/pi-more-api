# Changelog

## [0.2.0] - 2026-12-28

### Added

- `anthropic-messages` API format alongside `openai-completions`, selectable in `/more-api`.
- Anthropic-aware model discovery: `x-api-key`, `anthropic-version: 2023-06-01`, and a bearer `Authorization` header for gateways that require it.
- `normalizeBaseUrlForApi` strips a trailing `/v1` (and `/messages`) for `anthropic-messages` providers, since the Anthropic SDK appends `/v1/messages`.
- Entry points ending in `/messages` are normalized like `/chat/completions` ones.

### Changed

- The wizard no longer forces one wire format; the selected format is stored per provider as `api` and used for discovery, registration, and proxy routing.
- Saved providers without `api` default to `openai-completions`, so existing configuration keeps working.
- README, package description, and keywords updated to cover Anthropic-compatible APIs.

## [0.1.0] - 2026-12-05

### Added

- `/login`-style TUI to register OpenAI-compatible API providers.
- Automatic model discovery from `GET {base}/v1/models` (falls back to `{base}/models`).
- Searchable multi-select model picker with manual model-id entry on failure.
- Per-provider HTTP(S) proxy through an `undici` `ProxyAgent`.
- `/more-api-list` to list, edit, and delete saved providers.
- Per-provider context window, max output tokens, and reasoning flag.
