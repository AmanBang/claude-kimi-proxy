import { Request, Response, NextFunction } from 'express';
import { config } from './config';

/**
 * Validates the incoming x-api-key header against the configured PROXY_API_KEY.
 * If PROXY_API_KEY is not set, all requests pass through.
 */
export function authMiddleware(req: Request, res: Response, next: NextFunction): void {
  // Skip auth for health check
  if (req.path === '/health') {
    next();
    return;
  }

  // If no proxy API key configured, allow all traffic
  if (!config.proxyApiKey) {
    next();
    return;
  }

  const authHeader = req.headers['x-api-key'] as string | undefined;

  if (!authHeader || authHeader !== config.proxyApiKey) {
    res.status(401).json({
      type: 'error',
      error: {
        type: 'authentication_error',
        message: 'Invalid x-api-key',
      },
    });
    return;
  }

  next();
}