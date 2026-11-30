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
export declare class DiscogsError extends Error {
    readonly statusCode: number;
    /** Response headers, when the error came from an HTTP response (e.g. `retry-after` on a 429). */
    readonly headers?: IncomingHttpHeaders;
    /** Set when the error response's body was also not valid JSON. */
    invalidJson?: InvalidJsonDetails;
    constructor(statusCode?: number, message?: string, headers?: IncomingHttpHeaders);
    toString(): string;
}
/**
 * Discogs authorization error.
 */
export declare class AuthError extends DiscogsError {
    constructor();
}
/**
 * A successful (< 400) response whose body was not valid JSON — typically a
 * truncated body. Not a DiscogsError: there is no error status to report.
 */
export declare class InvalidJsonError extends Error {
    readonly invalidJson: InvalidJsonDetails;
    constructor(details: InvalidJsonDetails, cause: Error);
}
/**
 * The request did not complete within the client's configured `timeout`.
 */
export declare class RequestTimeoutError extends Error {
    readonly code = "ETIMEDOUT";
    readonly timeoutMs: number;
    constructor(timeoutMs: number);
}
//# sourceMappingURL=error.d.ts.map