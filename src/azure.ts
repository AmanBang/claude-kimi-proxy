import { config } from './config';
import { OpenAIRequest } from './models';

/**
 * Send a chat completion request to Azure AI Foundry (OpenAI-compatible v1 API).
 * Returns the raw Response for consumption.
 */
export async function sendChatCompletion(
  request: OpenAIRequest
): Promise<Response> {
  const url = `${config.azureEndpoint}/chat/completions`;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'api-key': config.azureApiKey,
  };

  const response = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(request),
  });

  if (!response.ok) {
    const errorBody = await response.text();
    let errorJson: unknown;
    try {
      errorJson = JSON.parse(errorBody);
    } catch {
      errorJson = { message: errorBody };
    }
    throw new AzureAPIError(response.status, errorJson);
  }

  return response;
}

export class AzureAPIError extends Error {
  public statusCode: number;
  public errorBody: unknown;

  constructor(statusCode: number, errorBody: unknown) {
    const msg = typeof errorBody === 'object' && errorBody !== null
      ? (errorBody as Record<string, unknown>).error
        ? (typeof (errorBody as Record<string, unknown>).error === 'object'
            ? ((errorBody as Record<string, unknown>).error as Record<string, unknown>).message
            : (errorBody as Record<string, unknown>).error)
        : JSON.stringify(errorBody)
      : String(errorBody);

    super(`Azure API Error (${statusCode}): ${msg}`);
    this.statusCode = statusCode;
    this.errorBody = errorBody;
  }
}