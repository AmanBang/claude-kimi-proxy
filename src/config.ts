import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.resolve(__dirname, '..', '.env') });

export interface AppConfig {
  port: number;
  azureEndpoint: string;
  azureApiKey: string;
  azureModel: string;
  proxyApiKey: string;
}

function requireEnv(key: string): string {
  const value = process.env[key];
  if (!value) {
    throw new Error(`Missing required environment variable: ${key}`);
  }
  return value;
}

export const config: AppConfig = {
  port: parseInt(process.env.PROXY_PORT || '3080', 10),
  azureEndpoint: requireEnv('AZURE_FOUNDRY_ENDPOINT').replace(/\/$/, ''),
  azureApiKey: requireEnv('AZURE_FOUNDRY_API_KEY'),
  azureModel: requireEnv('AZURE_FOUNDRY_MODEL'),
  proxyApiKey: process.env.PROXY_API_KEY || '',
};