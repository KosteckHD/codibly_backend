import type { ErrorRequestHandler } from 'express';
import { ZodError } from 'zod';

export class HttpError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string) {
    super(message);
  }
}

export const handleError: ErrorRequestHandler = (error: unknown, _req, res, next) => {
  if (res.headersSent) {
    next(error);
    return;
  }

  if (error instanceof HttpError) {
    res.status(error.status).json({ error: { code: error.code, message: error.message } });
    return;
  }

  if (error instanceof ZodError) {
    res.status(400).json({ error: {
      code: 'INVALID_INPUT',
      message: 'Check the request parameters.',
      fields: error.issues.map(({ path, message }) => ({ path: path.join('.'), message })),
    } });
    return;
  }

  const status = error instanceof URIError ? 400 :
    typeof error === 'object' && error !== null && 'status' in error ? error.status : undefined;
  if (status === 400 || status === 413 || status === 415) {
    const messages = { 400: 'Malformed request.', 413: 'Request body is too large.', 415: 'Unsupported body format.' };
    res.status(status).json({ error: { code: 'INVALID_REQUEST', message: messages[status] } });
    return;
  }

  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
  console.error('Unhandled API error', { name: error instanceof Error ? error.name : undefined, code });
  res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Unexpected server error.' } });
};
