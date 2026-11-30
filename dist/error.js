"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.RequestTimeoutError = exports.InvalidJsonError = exports.AuthError = exports.DiscogsError = void 0;
/**
 * Discogs generic error.
 */
class DiscogsError extends Error {
    constructor(statusCode = 404, message = 'Unknown error.', headers) {
        super(message);
        this.name = 'DiscogsError';
        this.statusCode = statusCode;
        if (headers) {
            this.headers = headers;
        }
        // Restore prototype chain (required when extending Error in TS/ES5 targets)
        Object.setPrototypeOf(this, new.target.prototype);
    }
    toString() {
        return `${this.name}: ${this.statusCode} ${this.message}`;
    }
}
exports.DiscogsError = DiscogsError;
/**
 * Discogs authorization error.
 */
class AuthError extends DiscogsError {
    constructor() {
        super(401, 'You must authenticate to access this resource.');
        this.name = 'AuthError';
        Object.setPrototypeOf(this, new.target.prototype);
    }
}
exports.AuthError = AuthError;
/**
 * A successful (< 400) response whose body was not valid JSON — typically a
 * truncated body. Not a DiscogsError: there is no error status to report.
 */
class InvalidJsonError extends Error {
    constructor(details, cause) {
        super(`Invalid JSON in Discogs response: ${cause.message}`);
        this.name = 'InvalidJsonError';
        this.invalidJson = details;
        Object.setPrototypeOf(this, new.target.prototype);
    }
}
exports.InvalidJsonError = InvalidJsonError;
/**
 * The request did not complete within the client's configured `timeout`.
 */
class RequestTimeoutError extends Error {
    constructor(timeoutMs) {
        super(`Discogs request timed out after ${timeoutMs}ms`);
        this.code = 'ETIMEDOUT';
        this.name = 'RequestTimeoutError';
        this.timeoutMs = timeoutMs;
        Object.setPrototypeOf(this, new.target.prototype);
    }
}
exports.RequestTimeoutError = RequestTimeoutError;
//# sourceMappingURL=error.js.map