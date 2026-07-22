import express from 'express';
import cors from 'cors';
import { config } from './config';
import { authMiddleware } from './auth';
import { anthropicToOpenAI, openAIToAnthropic } from './anthropic';
import { sendChatCompletion } from './azure';
import { transformOpenAIStreamToAnthropic } from './stream';
import { estimateTokenCount } from './tokenizer';
import { AnthropicRequest, AnthropicStreamEvent } from './models';

const app = express();

// Middleware
app.use(cors());
app.use(express.json({ limit: '10mb' }));
app.use(authMiddleware);

// Health check
app.get('/health', (_req, res) => {
  res.json({
    status: 'ok',
    proxy: 'claude-kimi-proxy',
    target: config.azureEndpoint,
    model: config.azureModel,
  });
});

// POST /v1/messages — Main chat completion endpoint
app.post('/v1/messages', async (req, res) => {
  try {
    const anthropicReq = req.body as AnthropicRequest;

    // Validate required fields
    if (!anthropicReq.messages || !Array.isArray(anthropicReq.messages)) {
      res.status(400).json({
        type: 'error',
        error: { type: 'invalid_request_error', message: 'messages is required' },
      });
      return;
    }
    if (!anthropicReq.max_tokens) {
      res.status(400).json({
        type: 'error',
        error: { type: 'invalid_request_error', message: 'max_tokens is required' },
      });
      return;
    }

    // Convert to OpenAI format
    const openaiReq = anthropicToOpenAI(anthropicReq, config.azureModel);

    if (anthropicReq.stream) {
      // — Streaming mode —
      const azureResponse = await sendChatCompletion({ ...openaiReq, stream: true });

      // Set SSE headers
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');

      await transformOpenAIStreamToAnthropic(
        azureResponse,
        (event: AnthropicStreamEvent) => {
          const data = JSON.stringify(event);
          res.write(`event: ${event.type}\ndata: ${data}\n\n`);
        },
        config.azureModel
      );

      res.end();
    } else {
      // — Non-streaming mode —
      const azureResponse = await sendChatCompletion(openaiReq);
      const openaiData = (await azureResponse.json()) as Parameters<typeof openAIToAnthropic>[0];
      const anthropicResponse = openAIToAnthropic(openaiData, config.azureModel);

      res.setHeader('Content-Type', 'application/json');
      res.json(anthropicResponse);
    }
  } catch (error: unknown) {
    console.error('Error processing /v1/messages:', error);

    const err = error as { statusCode?: number; errorBody?: unknown; message?: string };
    const statusCode = err.statusCode || 500;
    const errorMessage = err.message || 'Internal server error';

    // Format error in Anthropic style
    res.status(statusCode).json({
      type: 'error',
      error: {
        type: statusCode === 429 ? 'rate_limit_error'
          : statusCode === 401 || statusCode === 403 ? 'authentication_error'
          : statusCode >= 500 ? 'api_error'
          : 'invalid_request_error',
        message: errorMessage,
      },
    });
  }
});

// POST /v1/messages/count_tokens — Token counting endpoint
app.post('/v1/messages/count_tokens', (req, res) => {
  try {
    const body = req.body as {
      model?: string;
      messages: AnthropicRequest['messages'];
      system?: string | { type: 'text'; text: string }[];
      tools?: unknown[];
    };

    const result = estimateTokenCount(body.messages, body.system, body.tools);
    res.json(result);
  } catch (error: unknown) {
    console.error('Error processing /v1/messages/count_tokens:', error);
    res.status(500).json({
      type: 'error',
      error: { type: 'api_error', message: 'Token counting failed' },
    });
  }
});

// Start server
app.listen(config.port, () => {
  console.log(`\n========================================`);
  console.log(`  Claude-Kimi Proxy Server`);
  console.log(`  Port: ${config.port}`);
  console.log(`  Target: ${config.azureEndpoint}`);
  console.log(`  Model: ${config.azureModel}`);
  console.log(`========================================\n`);
  console.log(`Set ANTHROPIC_BASE_URL=http://localhost:${config.port}`);
  console.log(`Set ANTHROPIC_AUTH_TOKEN=any-value\n`);
});

export default app;