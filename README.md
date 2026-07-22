# Claude-Kimi Proxy

A local proxy server that translates Anthropic Messages API requests (from Claude Code) into OpenAI Chat Completions API requests for Azure AI Foundry hosting Kimi-K2.7-Code.

```
Claude Code (Anthropic API) → Local Proxy (Node.js) → Azure AI Foundry (OpenAI API) → Kimi-K2.7-Code
```

## Setup

### 1. Install dependencies

```bash
cd claude-kimi-proxy
npm install
```

### 2. Configure environment

Edit `.env` with your Azure AI Foundry credentials:

```
AZURE_FOUNDRY_ENDPOINT=https://your-resource.services.ai.azure.com/openai/v1
AZURE_FOUNDRY_API_KEY=your-api-key
AZURE_FOUNDRY_MODEL=Kimi-K2.7-Code
PROXY_API_KEY=     # optional: set to protect the proxy
```

### 3. Start the proxy

```bash
npm run dev
```

### 4. Configure Claude Code

```bash
export ANTHROPIC_BASE_URL="http://localhost:3080"
export ANTHROPIC_AUTH_TOKEN="any-value"
claude
```

## Endpoints

| Endpoint | Description |
|---|---|
| `POST /v1/messages` | Main chat completion (streaming + non-streaming) |
| `POST /v1/messages/count_tokens` | Token counting |
| `GET /health` | Health check |

## Features

- Full Anthropic Messages API → OpenAI Chat Completions format conversion
- SSE streaming with correct event types (message_start, content_block_delta, etc.)
- Tool/function calling translation (tool_use ↔ tool_calls)
- System prompt handling
- Kimi K2.7 thinking mode support
- Token counting endpoint

## Testing

```bash
# Non-streaming
curl http://localhost:3080/v1/messages \
  -H "x-api-key: any-value" \
  -H "anthropic-version: 2023-06-01" \
  -H "Content-Type: application/json" \
  -d '{"model":"Kimi-K2.7-Code","max_tokens":100,"messages":[{"role":"user","content":"Hello"}]}'

# Streaming
curl http://localhost:3080/v1/messages \
  -H "x-api-key: any-value" \
  -H "anthropic-version: 2023-06-01" \
  -H "Content-Type: application/json" \
  -d '{"model":"Kimi-K2.7-Code","max_tokens":100,"messages":[{"role":"user","content":"Hello"}],"stream":true}'
```