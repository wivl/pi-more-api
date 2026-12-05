# pi-more-api

A Pi extension that registers OpenAI-compatible APIs through a `/login`-style TUI.

- Add a provider with a name, entry point, API key, and optional HTTP proxy.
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
 Add OpenAI-compatible API (1/9)

 Name
 > My API

 enter next · esc cancel
──────────────────────────────────────────────
```

Flow:

1. Name (the provider id is derived automatically, for example `my-api`)
2. Entry point, such as `https://api.example.com` or `http://127.0.0.1:11434`
3. API key (masked; press `Ctrl+R` to show or hide it)
4. Optional HTTP proxy, such as `127.0.0.1:7890`
5. Automatic model discovery and multi-select
6. Context window (default `256000`)
7. Max output tokens (default `16384`)
8. Reasoning support (default `no`)
9. Review and save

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

If `{base}` already ends in a version such as `/v1`, only `{base}/models` is
tried. Otherwise these URLs are tried in order:

1. `{base}/v1/models`
2. `{base}/models`

The URL that succeeds determines the saved base URL. `/v1/models` is preferred
because many gateways serve the model catalog at the root but handle chat at
`/v1/chat/completions`. For example, entering `http://127.0.0.1:11434` and
finding `/v1/models` saves `http://127.0.0.1:11434/v1`. A server that only has a
root `/models` endpoint falls back to the root base URL.

Accepted response shapes include `{ "data": [{ "id": "..." }] }`,
`{ "models": [...] }`, and a plain array of strings or objects with
`id` / `name` / `model`.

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

- Only the `openai-completions` wire format is registered.
- Model discovery assumes an OpenAI-compatible `GET /models` endpoint.
- A provider shares one context window and one output limit across all of its
  selected models.
- Azure-specific API-key headers and non-chat models are not handled specially;
  non-chat models appear in the list and can be deselected.
