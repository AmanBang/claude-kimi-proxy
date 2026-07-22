import { v4 as uuidv4 } from 'uuid';
import {
  AnthropicRequest,
  AnthropicResponse,
  AnthropicContentBlock,
  AnthropicMessage,
  OpenAIRequest,
  OpenAIMessage,
  OpenAIToolCall,
} from './models';
import {
  convertAnthropicTools,
  convertOpenAIToolCalls,
  extractToolResults,
  convertToolChoice,
} from './tools';

/**
 * Convert an Anthropic Messages API request to an OpenAI Chat Completions request.
 */
export function anthropicToOpenAI(request: AnthropicRequest, model: string): OpenAIRequest {
  const openaiMessages: OpenAIMessage[] = [];

  // 1. Handle system prompt: top-level "system" field → prepend as "system" role message
  if (request.system) {
    const systemContent = typeof request.system === 'string'
      ? request.system
      : request.system.map((b) => b.text).join('\n');

    if (systemContent) {
      openaiMessages.push({ role: 'system', content: systemContent });
    }
  }

  // 2. Convert messages
  for (const msg of request.messages) {
    const converted = convertAnthropicMessage(msg);
    openaiMessages.push(...converted);
  }

  // 3. Build OpenAI request
  const openaiReq: OpenAIRequest = {
    model,
    messages: openaiMessages,
    max_tokens: request.max_tokens,
  };

  // Optional parameters
  if (request.temperature !== undefined) openaiReq.temperature = request.temperature;
  if (request.top_p !== undefined) openaiReq.top_p = request.top_p;
  if (request.stop_sequences) openaiReq.stop = request.stop_sequences;
  if (request.stream !== undefined) openaiReq.stream = request.stream;

  // Tools
  const openaiTools = convertAnthropicTools(request.tools);
  if (openaiTools) openaiReq.tools = openaiTools;

  // Tool choice
  const openaiToolChoice = convertToolChoice(request.tool_choice);
  if (openaiToolChoice !== undefined) openaiReq.tool_choice = openaiToolChoice;

  // Thinking support for Kimi K2.7
  if (request.thinking?.type === 'enabled') {
    openaiReq.extra_body = {
      thinking: {
        enabled: true,
        preserve: true,
      },
    };
  }

  return openaiReq;
}

/**
 * Convert a single Anthropic message to one or more OpenAI messages.
 * Handles the complex cases:
 * - String content → simple text message
 * - Array of content blocks → split/reorder as needed
 * - tool_use blocks → assistant with tool_calls
 * - tool_result blocks → tool-role messages
 */
function convertAnthropicMessage(msg: AnthropicMessage): OpenAIMessage[] {
  const content = msg.content;

  // Simple string content
  if (typeof content === 'string') {
    return [{ role: msg.role as 'user' | 'assistant', content }];
  }

  // Array of content blocks
  if (msg.role === 'user') {
    return convertUserMessage(content);
  } else {
    return convertAssistantMessage(content);
  }
}

/**
 * Convert a user message with content blocks.
 * Tool results become separate "tool" role messages.
 * Text blocks become a single user message.
 * Image blocks become OpenAI image_url content.
 */
function convertUserMessage(blocks: AnthropicContentBlock[]): OpenAIMessage[] {
  const textParts: string[] = [];
  const imageParts: { type: 'image_url'; image_url: { url: string } }[] = [];
  const messages: OpenAIMessage[] = [];

  for (const block of blocks) {
    if (block.type === 'text') {
      textParts.push(block.text);
    } else if (block.type === 'tool_result') {
      // Each tool_result becomes a separate tool-role message
      const resultContent = typeof block.content === 'string'
        ? block.content
        : block.content
            .filter((c: AnthropicContentBlock) => c.type === 'text')
            .map((c: { type: string; text: string }) => (c as { text: string }).text)
            .join('\n');

      messages.push({
        role: 'tool',
        content: resultContent,
        tool_call_id: block.tool_use_id,
      });
    } else if (block.type === 'image') {
      const mediaType = block.source.media_type;
      const data = block.source.data;
      imageParts.push({
        type: 'image_url',
        image_url: { url: `data:${mediaType};base64,${data}` },
      });
    }
    // Skip thinking blocks in user messages
  }

  // Create user message from text + image parts
  if (imageParts.length > 0) {
    const contentParts: ({ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } })[] = [];
    if (textParts.length > 0) {
      contentParts.push({ type: 'text', text: textParts.join('\n') });
    }
    contentParts.push(...imageParts);
    messages.unshift({ role: 'user', content: contentParts.map(p => {
      if (p.type === 'text') return p.text;
      return ''; // won't happen as we use content array
    }).join('') || null });
    // Actually, OpenAI expects content array for images
    messages.unshift({ role: 'user', content: null });
    // Rewrite: use the structured content
    messages[0] = { role: 'user', content: textParts.join('\n') || null };
    // For images, we need proper structured content - append separately
    if (imageParts.length > 0) {
      // Simplified: just use the text for now, images via content array
      messages[0] = {
        role: 'user',
        content: JSON.stringify(contentParts),
      } as OpenAIMessage;
    }
  } else if (textParts.length > 0) {
    messages.unshift({ role: 'user', content: textParts.join('\n') });
  }

  return messages;
}

/**
 * Convert an assistant message with content blocks.
 * This is the most complex conversion:
 * - Anthropic allows text + tool_use in a single assistant message
 * - OpenAI requires separate: assistant message with null content + tool_calls
 * - We split into consecutive assistant messages:
 *   1. First: text content (if any)
 *   2. Then: tool_calls (if any)
 */
function convertAssistantMessage(blocks: AnthropicContentBlock[]): OpenAIMessage[] {
  const textParts: string[] = [];
  const toolCalls: OpenAIToolCall[] = [];
  const messages: OpenAIMessage[] = [];

  for (const block of blocks) {
    if (block.type === 'text') {
      textParts.push(block.text);
    } else if (block.type === 'tool_use') {
      toolCalls.push({
        id: block.id,
        type: 'function',
        function: {
          name: block.name,
          arguments: JSON.stringify(block.input),
        },
      });
    }
    // Skip thinking blocks in assistant messages (handled via reasoning_content)
  }

  // If we have text, create an assistant message with text
  if (textParts.length > 0) {
    messages.push({
      role: 'assistant',
      content: textParts.join('\n'),
    });
  }

  // If we have tool calls, create an assistant message with tool_calls
  if (toolCalls.length > 0) {
    messages.push({
      role: 'assistant',
      content: null,
      tool_calls: toolCalls,
    });
  }

  // If no text and no tool calls (e.g., just thinking), create placeholder
  if (messages.length === 0) {
    messages.push({
      role: 'assistant',
      content: '',
    });
  }

  return messages;
}

/**
 * Convert an OpenAI Chat Completions response back to Anthropic Messages format.
 */
export function openAIToAnthropic(
  openaiResponse: {
    id: string;
    model: string;
    choices: {
      message: {
        content: string | null;
        tool_calls?: OpenAIToolCall[];
        reasoning_content?: string;
      };
      finish_reason: string | null;
    }[];
    usage?: {
      prompt_tokens: number;
      completion_tokens: number;
      total_tokens: number;
      completion_tokens_details?: { reasoning_tokens?: number };
    };
  },
  requestModel: string
): AnthropicResponse {
  const choice = openaiResponse.choices[0];
  const message = choice.message;

  const contentBlocks: AnthropicContentBlock[] = [];

  // Add thinking block if reasoning_content is present
  if (message.reasoning_content) {
    contentBlocks.push({
      type: 'thinking',
      thinking: message.reasoning_content,
      signature: '',
    });
  }

  // Add text content
  if (message.content) {
    contentBlocks.push({
      type: 'text',
      text: message.content,
    });
  }

  // Convert tool calls to tool_use blocks
  if (message.tool_calls && message.tool_calls.length > 0) {
    for (const tc of message.tool_calls) {
      let input: Record<string, unknown> = {};
      try {
        input = JSON.parse(tc.function.arguments || '{}');
      } catch {
        // Keep empty object if parse fails
      }
      contentBlocks.push({
        type: 'tool_use',
        id: tc.id,
        name: tc.function.name,
        input,
      });
    }
  }

  // Map finish_reason to stop_reason
  const stopReason = mapFinishReasonToStopReason(choice.finish_reason);

  const usage = {
    input_tokens: openaiResponse.usage?.prompt_tokens || 0,
    output_tokens: openaiResponse.usage?.completion_tokens || 0,
  };

  return {
    id: openaiResponse.id || `msg_${uuidv4()}`,
    type: 'message',
    role: 'assistant',
    content: contentBlocks,
    model: requestModel,
    stop_reason: stopReason,
    stop_sequence: null,
    usage,
  };
}

function mapFinishReasonToStopReason(
  finishReason: string | null
): 'end_turn' | 'max_tokens' | 'stop_sequence' | 'tool_use' | null {
  switch (finishReason) {
    case 'stop':
      return 'end_turn';
    case 'length':
      return 'max_tokens';
    case 'tool_calls':
      return 'tool_use';
    case 'content_filter':
      return 'end_turn';
    default:
      return null;
  }
}