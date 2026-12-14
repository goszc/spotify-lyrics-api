/**
 * Application error with an HTTP status, a stable machine-readable code and a
 * message that is safe to expose to API clients.
 */
export class AppError extends Error {
  constructor(status, code, message, { expose = true, cause, details } = {}) {
    super(message, cause ? { cause } : undefined);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.expose = expose;
    if (details !== undefined) this.details = details;
  }
}

export function isAppError(error) {
  return error instanceof AppError;
}
