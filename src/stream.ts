import { v4 as uuidv4 } from 'uuid';
import { OpenAIDeltaChunk, AnthropicStreamEvent, AnthropicResponse } from './models';

/**
 * Transform an OpenAI SSE stream into Anthropic SSE events.
 * Calls the provided `onEvent` callback for each Anthropic SSE event.
 */
export async function transformOpenAIStreamToAnthropic(
  openaiResponse: Response,
  onEvent: (event: AnthropicStreamEvent) => void,
  model: string
): Promise<AnthropicResponse> {
  const reader = openaiResponse.body?.getReader();
  if (!reader) {
    throw new Error('Response body is not readable');
  }

  const decoder = new TextDecoder();
  let buffer = '';

  const messageId = `msg_${uuidv4()}`;
  let messageStarted = false;
  let currentBlockIndex = 0;
  let currentBlockType: 'text' | 'tool_use' | null = null;
  let textContent = '';
  let currentToolCallId = '';
  let currentToolCallName = '';
  let currentToolCallArgs = '';
  let finishReason: string | null = null;
  let outputTokens = 0;
  let inputTokens = 0;
  let reasoningContent = '';
  let reasoningBlockIndex = -1;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || !trimmed.startsWith('data:')) continue;

        const dataStr = trimmed.slice(5).trim();
        if (dataStr === '[DONE]') {
          // Stream finished
          handleStreamEnd();
          continue;
        }

        try {
          const chunk: OpenAIDeltaChunk = JSON.parse(dataStr);
          processChunk(chunk);
        } catch {
          // Skip malformed chunks
        }
      }
    }

    // Process remaining buffer
    if (buffer.trim()) {
      const line = buffer.trim();
      if (line.startsWith('data:')) {
        const dataStr = line.slice(5).trim();
        if (dataStr !== '[DONE]') {
          try {
            const chunk: OpenAIDeltaChunk = JSON.parse(dataStr);
            processChunk(chunk);
          } catch {
            // Skip
          }
        }
      }
    }
  } finally {
    reader.releaseLock();
  }

  function processChunk(chunk: OpenAIDeltaChunk): void {
    // Track usage
    if (chunk.usage) {
      outputTokens = chunk.usage.completion_tokens || outputTokens;
      inputTokens = chunk.usage.prompt_tokens || inputTokens;
    }

    const delta = chunk.choices?.[0]?.delta;
    const chunkFinishReason = chunk.choices?.[0]?.finish_reason;

    if (!delta && !chunkFinishReason) return;

    // Start message if not started
    if (!messageStarted) {
      messageStarted = true;
      onEvent({
        type: 'message_start',
        message: {
          id: messageId,
          type: 'message',
          role: 'assistant',
          model,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 0, output_tokens: 0 },
        },
      });
    }

    // Handle reasoning_content (Kimi thinking tokens)
    if (delta?.reasoning_content) {
      if (reasoningBlockIndex === -1) {
        reasoningBlockIndex = currentBlockIndex++;
        onEvent({
          type: 'content_block_start',
          index: reasoningBlockIndex,
          content_block: { type: 'text', text: '' }, // thinking mapped as special text
        });
      }
      reasoningContent += delta.reasoning_content;
      // We don't stream thinking deltas to avoid protocol issues, accumulate for final response
    }

    // Handle text content
    if (delta?.content) {
      if (currentBlockType !== 'text') {
        // Close previous tool_use block if open
        if (currentBlockType === 'tool_use') {
          onEvent({ type: 'content_block_stop', index: currentBlockIndex - 1 });
        }
        currentBlockType = 'text';
        onEvent({
          type: 'content_block_start',
          index: currentBlockIndex,
          content_block: { type: 'text', text: '' },
        });
        currentBlockIndex++;
      }
      textContent += delta.content;
      onEvent({
        type: 'content_block_delta',
        index: currentBlockIndex - 1,
        delta: { type: 'text_delta', text: delta.content },
      });
    }

    // Handle tool calls
    if (delta?.tool_calls) {
      for (const tc of delta.tool_calls) {
        if (currentBlockType === 'text') {
          // Close text block before starting tool_use
          onEvent({ type: 'content_block_stop', index: currentBlockIndex - 1 });
        }

        if (tc.id) {
          // New tool call starting
          currentBlockType = 'tool_use';
          currentToolCallId = tc.id;
          currentToolCallName = tc.function?.name || '';
          currentToolCallArgs = '';
          onEvent({
            type: 'content_block_start',
            index: currentBlockIndex,
            content_block: { type: 'tool_use', id: tc.id, name: tc.function?.name || '', input: {} },
          });
          currentBlockIndex++;
        }

        if (tc.function?.arguments) {
          currentToolCallArgs += tc.function.arguments;
          onEvent({
            type: 'content_block_delta',
            index: currentBlockIndex - 1,
            delta: { type: 'input_json_delta', partial_json: tc.function.arguments },
          });
        }
      }
    }

    // Handle finish_reason
    if (chunkFinishReason) {
      finishReason = chunkFinishReason;
    }
  }

  function handleStreamEnd(): void {
    // Close current content block if open
    if (currentBlockType) {
      onEvent({ type: 'content_block_stop', index: currentBlockIndex - 1 });
    }

    // Send message_delta with stop_reason and usage
    onEvent({
      type: 'message_delta',
      delta: {
        stop_reason: mapFinishReason(finishReason),
        stop_sequence: null,
      },
      usage: { output_tokens: outputTokens },
    });

    // Send message_stop
    onEvent({ type: 'message_stop' });
  }

  // Build the final accumulated response
  return buildFinalResponse(
    messageId,
    model,
    textContent,
    currentToolCallName,
    currentToolCallArgs,
    currentToolCallId,
    finishReason,
    inputTokens,
    outputTokens,
    reasoningContent
  );
}

function mapFinishReason(reason: string | null): string | null {
  switch (reason) {
    case 'stop': return 'end_turn';
    case 'length': return 'max_tokens';
    case 'tool_calls': return 'tool_use';
    case 'content_filter': return 'end_turn';
    default: return null;
  }
}

function buildFinalResponse(
  messageId: string,
  model: string,
  textContent: string,
  toolCallName: string,
  toolCallArgs: string,
  toolCallId: string,
  finishReason: string | null,
  inputTokens: number,
  outputTokens: number,
  reasoningContent: string
): AnthropicResponse {
  const content = [];

  if (reasoningContent) {
    content.push({ type: 'thinking' as const, thinking: reasoningContent, signature: '' });
  }

  if (textContent) {
    content.push({ type: 'text' as const, text: textContent });
  }

  if (toolCallName) {
    let input: Record<string, unknown> = {};
    try {
      input = JSON.parse(toolCallArgs || '{}');
    } catch {
      // ignore
    }
    content.push({ type: 'tool_use' as const, id: toolCallId, name: toolCallName, input });
  }

  return {
    id: messageId,
    type: 'message',
    role: 'assistant',
    content,
    model,
    stop_reason: mapFinishReason(finishReason) as AnthropicResponse['stop_reason'],
    stop_sequence: null,
    usage: {
      input_tokens: inputTokens,
      output_tokens: outputTokens,
    },
  };
}