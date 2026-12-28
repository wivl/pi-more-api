# pi-more-api

A Pi extension that registers OpenAI-compatible and Anthropic-compatible APIs through a `/login`-style TUI.

- Add a provider with an API format (`openai-completions` or `anthropic-messages`), entry point, API key, and optional HTTP proxy.
- Discover model ids automatically from `GET {entryPoint}/models`.
- Pick one or more models from a searchable multi-select list (all selected by default).
- Register the provider immediately; it is restored on every Pi start.
- Route only the configured provider through its proxy.
- Edit context window, max output tokens, and reasoning support.
- List, edit, and delete saved providers with a second command.

## Install

### From GitHub

Once the repository is pushed to `github.com/wivl/pi-more-api`:

```bash
pi install git:github.com/wivl/pi-more-api
```

Pin a tag or commit for a reproducible install:

```bash
pi install git:github.com/wivl/pi-more-api@v0.1.0
```

The full URL form works too:

```bash
pi install https://github.com/wivl/pi-more-api
```

Pi installs the package and its runtime dependencies automatically.

### From a local checkout

From the package directory:

```bash
npm install
pi install .
```

Or load it for one run without installing:

```bash
pi -e .
```

The package only declares `undici` as a runtime dependency. Pi supplies
`@earendil-works/pi-ai`, `@earendil-works/pi-coding-agent`, and
`@earendil-works/pi-tui` as peer dependencies.

## Commands

### `/more-api`

Opens the add-provider wizard:

```text
──────────────────────────────────────────────
 Add API provider (1/10)

 Name
 > My API

 enter next · esc cancel
──────────────────────────────────────────────
```

Flow:

1. Name (the provider id is derived automatically, for example `my-api`)
2. API format: `openai-completions` (default) or `anthropic-messages`
3. Entry point, such as `https://api.example.com` or `http://127.0.0.1:11434`
4. API key (masked; press `Ctrl+R` to show or hide it)
5. Optional HTTP proxy, such as `127.0.0.1:7890`
6. Automatic model discovery and multi-select
7. Context window (default `256000`)
8. Max output tokens (default `16384`)
9. Reasoning support (default `no`)
10. Review and save

Model picker keys:

- `↑` / `↓` move
- `Space` toggle
- `Tab` select all / deselect all
- type to search
- `Enter` confirm
- `Esc` clear search or go back

If `/models` fails, the wizard offers manual model-id entry. In edit mode it can
also keep the existing model list.

### `/more-api-list`

Lists every provider saved by `more-api` and offers:

- Edit
- Delete

`/more-api list` is an alias.

## Model discovery

The entry point is normalized first:

| Input | Resolved |
| --- | --- |
| `api.example.com` | `https://api.example.com` |
| `127.0.0.1:11434` | `http://127.0.0.1:11434` |
| `https://api.example.com/v1/` | `https://api.example.com/v1` |
| `https://api.example.com/v1/chat/completions` | `https://api.example.com/v1` |
| `https://api.example.com/v1/messages` | `https://api.example.com/v1` |

If `{base}` already ends in a version such as `/v1`, only `{base}/models` is
tried. Otherwise these URLs are tried in order:

1. `{base}/v1/models`
2. `{base}/models`

The URL that succeeds determines the saved base URL. `/v1/models` is preferred
because many gateways serve the model catalog at the root but handle chat at
`/v1/chat/completions`. For example, entering `http://127.0.0.1:11434` and
finding `/v1/models` saves `http://127.0.0.1:11434/v1`. A server that only has a
root `/models` endpoint falls back to the root base URL.

For the Anthropic Messages format, requests use `x-api-key`,
`anthropic-version: 2023-06-01`, and an `Authorization: Bearer` header for
gateways that require bearer auth. Because the Anthropic SDK appends
`/v1/messages` to the configured base URL, a trailing `/v1` is removed when
saving: discovering `https://api.example.com/v1/models` saves
`https://api.example.com`.

Accepted response shapes include `{ "data": [{ "id": "..." }] }` (used by
both OpenAI and Anthropic), `{ "models": [...] }`, and a plain array of strings
or objects with `id` / `name` / `model`.

## Proxy behavior

Each provider has its own optional HTTP(S) proxy. It is used for:

- model discovery while adding or editing the provider
- all chat requests for that provider

The proxy is implemented with an `undici` `ProxyAgent` injected through the
provider's `streamSimple` handler. It does not change Pi's global
`HTTP_PROXY` / `HTTPS_PROXY` or affect other providers.

Supported forms:

```text
127.0.0.1:7890
http://127.0.0.1:7890
http://user:password@127.0.0.1:7890
https://proxy.example.com:8443
```

SOCKS proxies are not supported.

## Configuration

Saved providers live in:

```text
<agent-dir>/more-api.json
```

`<agent-dir>` is normally `~/.pi/agent` and follows `PI_CODING_AGENT_DIR` and
Pi's `--agent-dir` option.

```json
{
  "version": 1,
  "providers": [
    {
      "id": "my-api",
      "name": "My API",
      "api": "openai-completions",
      "baseUrl": "https://api.example.com/v1",
      "apiKey": "sk-...",
      "proxy": "http://127.0.0.1:7890",
      "models": ["gpt-4o", "gpt-4o-mini"],
      "contextWindow": 256000,
      "maxTokens": 16384,
      "reasoning": false,
      "createdAt": "2026-01-01T00:00:00.000Z",
      "updatedAt": "2026-01-01T00:00:00.000Z"
    }
  ]
}
```

Notes:

- `api` is either `openai-completions` or `anthropic-messages`. Older entries
  without `api` default to `openai-completions`.
- For `anthropic-messages`, `baseUrl` should not end in `/v1`; the Anthropic SDK
  appends `/v1/messages`.
- The file is written atomically and receives mode `0600` where the platform
  supports POSIX modes.
- API keys are stored only in this file, never in Pi's `auth.json`.
- Keys are escaped when passed to Pi so `$` and leading `!` are treated as
  literal characters.
- The wizard applies one context window, one output limit, and one reasoning
  flag to every model of a provider. The defaults are `256000`, `16384`, and
  `false`.

## Development

```bash
npm install
npm run typecheck
npm test
```

Run a local fake OpenAI server for manual testing:

```bash
npm run fake-server
```

Then add `http://127.0.0.1:<port>/v1` in `/more-api`.

## Limitations

- Supported wire formats are `openai-completions` and `anthropic-messages`.
- Model discovery assumes a `GET /models` endpoint (OpenAI-compatible or
  Anthropic-compatible).
- A provider shares one context window and one output limit across all of its
  selected models.
- Azure-specific API-key headers and non-chat models are not handled specially;
  non-chat models appear in the list and can be deselected.
