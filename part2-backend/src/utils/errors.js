class AppError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}
const ValidationError = (message, details) => new AppError(400, 'VALIDATION_ERROR', message, details);
const UnauthorizedError = (message = 'Unauthorized') => new AppError(401, 'UNAUTHORIZED', message);
const NotFoundError = (message = 'Not found', details) => new AppError(404, 'NOT_FOUND', message, details);
const ConflictError = (message, details) => new AppError(409, 'CONFLICT', message, details);
const UnprocessableError = (message, details) => new AppError(422, 'UNPROCESSABLE', message, details);
const RateLimitedError = (message, details) => new AppError(429, 'UPSTREAM_RATE_LIMITED', message, details);
const UpstreamError = (message, details, status = 502) => new AppError(status, status === 503 ? 'UPSTREAM_UNAVAILABLE' : 'UPSTREAM_ERROR', message, details);

module.exports = { AppError, ValidationError, UnauthorizedError, NotFoundError, ConflictError, UnprocessableError, RateLimitedError, UpstreamError };

