import {
  AnthropicTool,
  AnthropicContentBlock,
  AnthropicToolUseBlock,
  AnthropicToolResultBlock,
  OpenAITool,
  OpenAIToolCall,
  OpenAIMessage,
} from './models';

/**
 * Convert Anthropic tool definitions to OpenAI format.
 * Anthropic: { name, description, input_schema }
 * OpenAI: { type: "function", function: { name, description, parameters } }
 */
export function convertAnthropicTools(tools?: AnthropicTool[]): OpenAITool[] | undefined {
  if (!tools || tools.length === 0) return undefined;

  return tools.map((tool) => ({
    type: 'function' as const,
    function: {
      name: tool.name,
      description: tool.description || '',
      parameters: tool.input_schema,
    },
  }));
}

/**
 * Convert OpenAI tool_calls back to Anthropic tool_use content blocks.
 */
export function convertOpenAIToolCalls(
  toolCalls?: OpenAIToolCall[]
): AnthropicToolUseBlock[] | undefined {
  if (!toolCalls || toolCalls.length === 0) return undefined;

  return toolCalls.map((tc) => ({
    type: 'tool_use' as const,
    id: tc.id,
    name: tc.function.name,
    input: JSON.parse(tc.function.arguments || '{}'),
  }));
}

/**
 * Extract tool_result blocks from a user message and convert them to
 * OpenAI "tool"-role messages. Returns the remaining non-tool content
 * and the list of tool-role messages.
 */
export function extractToolResults(
  message: { role: 'user'; content: string | AnthropicContentBlock[] }
): { textContent: string | null; toolMessages: OpenAIMessage[] } {
  const blocks = typeof message.content === 'string'
    ? [{ type: 'text' as const, text: message.content }]
    : message.content;

  const toolMessages: OpenAIMessage[] = [];
  const textParts: string[] = [];

  for (const block of blocks) {
    if (block.type === 'tool_result') {
      const resultBlock = block as AnthropicToolResultBlock;
      const resultContent = typeof resultBlock.content === 'string'
        ? resultBlock.content
        : resultBlock.content
            .filter((c: AnthropicContentBlock) => c.type === 'text')
            .map((c: { type: string; text: string }) => (c as { text: string }).text)
            .join('\n');

      toolMessages.push({
        role: 'tool',
        content: resultContent,
        tool_call_id: resultBlock.tool_use_id,
      });
    } else if (block.type === 'text') {
      textParts.push((block as { text: string }).text);
    }
    // Skip thinking/image blocks in tool results
  }

  return {
    textContent: textParts.length > 0 ? textParts.join('\n') : null,
    toolMessages,
  };
}

/**
 * Convert Anthropic tool_choice to OpenAI format.
 */
export function convertToolChoice(
  toolChoice?: { type: 'auto' | 'any' | 'tool'; name?: string }
): 'none' | 'auto' | 'required' | { type: 'function'; function: { name: string } } | undefined {
  if (!toolChoice) return undefined;

  switch (toolChoice.type) {
    case 'auto':
      return 'auto';
    case 'any':
      return 'required';
    case 'tool':
      if (toolChoice.name) {
        return { type: 'function', function: { name: toolChoice.name } };
      }
      return 'auto';
    default:
      return undefined;
  }
}