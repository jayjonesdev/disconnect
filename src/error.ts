import type { IncomingHttpHeaders } from 'http';

/**
 * What the client received when a response body could not be parsed as JSON.
 * Attached as `err.invalidJson` so callers can log it and tell an error page
 * apart from a body cut off mid-stream (`bodyLength` < `contentLength`).
 */
export interface InvalidJsonDetails {
  url: string;
  status: number;
  contentType?: string;
  contentLength?: string;
  contentEncoding?: string;
  bodyLength: number;
  /** The first 200 characters of the body. */
  bodySnippet: string;
}

/**
 * Discogs generic error.
 */
export class DiscogsError extends Error {
  public readonly statusCode: number;
  /** Response headers, when the error came from an HTTP response (e.g. `retry-after` on a 429). */
  public readonly headers?: IncomingHttpHeaders;
  /** Set when the error response's body was also not valid JSON. */
  public invalidJson?: InvalidJsonDetails;

  constructor(
    statusCode = 404,
    message = 'Unknown error.',
    headers?: IncomingHttpHeaders
  ) {
    super(message);
    this.name = 'DiscogsError';
    this.statusCode = statusCode;
    if (headers) {
      this.headers = headers;
    }
    // Restore prototype chain (required when extending Error in TS/ES5 targets)
    Object.setPrototypeOf(this, new.target.prototype);
  }

  toString(): string {
    return `${this.name}: ${this.statusCode} ${this.message}`;
  }
}

/**
 * Discogs authorization error.
 */
export class AuthError extends DiscogsError {
  constructor() {
    super(401, 'You must authenticate to access this resource.');
    this.name = 'AuthError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/**
 * A successful (< 400) response whose body was not valid JSON — typically a
 * truncated body. Not a DiscogsError: there is no error status to report.
 */
export class InvalidJsonError extends Error {
  public readonly invalidJson: InvalidJsonDetails;

  constructor(details: InvalidJsonDetails, cause: Error) {
    super(`Invalid JSON in Discogs response: ${cause.message}`);
    this.name = 'InvalidJsonError';
    this.invalidJson = details;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/**
 * The request did not complete within the client's configured `timeout`.
 */
export class RequestTimeoutError extends Error {
  public readonly code = 'ETIMEDOUT';
  public readonly timeoutMs: number;

  constructor(timeoutMs: number) {
    super(`Discogs request timed out after ${timeoutMs}ms`);
    this.name = 'RequestTimeoutError';
    this.timeoutMs = timeoutMs;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}
