import { AnthropicMessage, AnthropicContentBlock } from './models';

/**
 * Estimate token count for Anthropic messages.
 * This is a rough approximation based on character count and content structure.
 * For production, you may want to use tiktoken or a proper tokenizer library,
 * or forward to Azure/OpenAI's token counting endpoint.
 */
export function estimateTokenCount(
  messages: AnthropicMessage[],
  system?: string | { type: 'text'; text: string }[],
  tools?: unknown[]
): { input_tokens: number } {
  let totalChars = 0;

  // System prompt
  if (system) {
    if (typeof system === 'string') {
      totalChars += system.length;
    } else {
      for (const block of system) {
        totalChars += block.text.length;
      }
    }
  }

  // Messages
  for (const msg of messages) {
    const content = msg.content;
    if (typeof content === 'string') {
      totalChars += content.length;
    } else {
      for (const block of content) {
        totalChars += estimateBlockChars(block);
      }
    }
    totalChars += 4; // role overhead
  }

  // Tools
  if (tools) {
    totalChars += JSON.stringify(tools).length;
  }

  // Rough estimate: ~4 chars per token for English text, ~2 for code
  // We use a conservative 3 chars/token
  const estimatedTokens = Math.ceil(totalChars / 3);

  return { input_tokens: estimatedTokens };
}

function estimateBlockChars(block: AnthropicContentBlock): number {
  switch (block.type) {
    case 'text':
      return block.text.length;
    case 'tool_use':
      return (block.name?.length || 0) + JSON.stringify(block.input || {}).length + 20;
    case 'tool_result':
      if (typeof block.content === 'string') {
        return block.content.length;
      }
      return block.content.reduce(
        (sum, b) => sum + (b.type === 'text' ? (b as { text: string }).text.length : 0),
        0
      );
    case 'thinking':
      return block.thinking.length;
    case 'image':
      return 1000; // Fixed overhead for images
    default:
      return 0;
  }
}