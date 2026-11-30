import * as https from 'https';
import * as zlib from 'zlib';
import * as url from 'url';
import {
  DiscogsError,
  AuthError,
  InvalidJsonError,
  RequestTimeoutError,
} from './error.js';
import type { InvalidJsonDetails } from './error.js';
import { util } from './util.js';
import { Queue } from './queue.js';
import { DiscogsOAuth } from './oauth.js';
import { database } from './database.js';
import { marketplace } from './marketplace.js';
import { user } from './user.js';
import { inventoryExport } from './inventoryExport.js';
import { inventoryUpload } from './inventoryUpload.js';
import type {
  Auth,
  ClientConfig,
  DiscogsCallback,
  RateLimit,
  RequestOptions,
  ResponseMeta,
} from './types.js';

// Read package metadata at runtime (resolves to the package root from dist/).
// eslint-disable-next-line @typescript-eslint/no-var-requires
const pkg: { version: string; homepage: string } = require('../package.json');

/**
 * Default configuration.
 */
const defaultConfig: ClientConfig = {
  host: 'api.discogs.com',
  port: 443,
  userAgent: 'DisConnectClient/' + pkg.version + ' +' + pkg.homepage,
  apiVersion: 'v2',
  outputFormat: 'discogs', // 'discogs' / 'plaintext' / 'html'
  requestLimit: 25, // Max requests per interval (unauthenticated)
  requestLimitAuth: 60, // Max requests per interval (authenticated)
  requestLimitInterval: 60000, // Request interval in milliseconds
  timeout: 0, // Per-request deadline in milliseconds (0 = no timeout)
  queue: true, // Use the built-in rate-limit queue unless a request says otherwise
};

/**
 * The request queue, shared by all DiscogsClient instances.
 */
const queue = new Queue({
  maxCalls: defaultConfig.requestLimit,
  interval: defaultConfig.requestLimitInterval,
});

export class DiscogsClient {
  config: ClientConfig;
  auth?: Auth;

  /**
   * @param userAgent - The user agent string, or an auth object as first arg
   * @param auth - Optional authorization data object
   */
  constructor(userAgent?: string | Auth, auth?: Auth) {
    // Start from a clone of the default configuration
    this.config = util.merge({} as ClientConfig, defaultConfig);

    // Set a custom User Agent when provided
    if (typeof userAgent === 'string') {
      this.config.userAgent = userAgent;
    }

    // No userAgent provided, but instead an auth object as the first argument
    if (typeof userAgent === 'object' && userAgent !== null) {
      auth = userAgent;
    }

    if (auth && typeof auth === 'object') {
      queue.setConfig({ maxCalls: this.config.requestLimitAuth });
      if (!('method' in auth) || !auth.method) {
        auth.method = 'discogs';
      }
      if (!('level' in auth) || auth.level === undefined) {
        if (auth.userToken) {
          auth.level = 2;
        } else if (auth.consumerKey && auth.consumerSecret) {
          auth.level = 1;
        } else {
          auth.level = 0;
        }
      }
      this.auth = util.merge({} as Auth, auth);
    } else {
      // Unauthenticated clients use the lower shared request limit
      queue.setConfig({ maxCalls: this.config.requestLimit });
    }
  }

  /**
   * Override the default configuration.
   */
  setConfig(customConfig: Partial<ClientConfig>): this {
    util.merge(this.config, customConfig);
    queue.setConfig({
      maxCalls: this.authenticated()
        ? this.config.requestLimitAuth
        : this.config.requestLimit,
      interval: this.config.requestLimitInterval,
    });
    return this;
  }

  /**
   * Return whether the client is authenticated for the optionally given level.
   */
  authenticated(level = 0): boolean {
    return (
      typeof this.auth !== 'undefined' &&
      this.auth.level > 0 &&
      this.auth.level >= level
    );
  }

  /**
   * Test authentication by getting the identity resource for the user.
   */
  getIdentity<T = unknown>(callback: DiscogsCallback<T>): this;
  getIdentity<T = unknown>(): Promise<T>;
  getIdentity<T = unknown>(
    callback?: DiscogsCallback<T>
  ): this | Promise<T> {
    return this.get<T>({ url: '/oauth/identity', authLevel: 2 }, callback as DiscogsCallback<T>);
  }

  /**
   * Get info about the Discogs API and this client.
   */
  about(callback: DiscogsCallback): this;
  about(): Promise<Record<string, unknown>>;
  about(
    callback?: DiscogsCallback
  ): this | Promise<Record<string, unknown>> {
    const clientInfo = {
      version: pkg.version,
      userAgent: this.config.userAgent,
      authMethod: this.auth ? this.auth.method : 'none',
      authLevel: this.auth ? this.auth.level : 0,
    };
    if (typeof callback === 'function') {
      return this.get('', (err, data) => {
        const d = data as Record<string, unknown> | undefined;
        if (d) {
          d.disconnect = clientInfo;
        }
        callback(err, d);
      });
    }
    return (this.get('') as Promise<Record<string, unknown>>).then((data) => {
      if (data) {
        data.disconnect = clientInfo;
      }
      return data;
    });
  }

  /**
   * Send a raw request.
   */
  _rawRequest(
    options: RequestOptions,
    callback: (
      err: Error | null,
      data?: string,
      rateLimit?: RateLimit | null,
      meta?: ResponseMeta
    ) => void
  ): this {
    let data: string | Record<string, unknown> | null = options.data || null;
    const method = options.method || 'GET';
    const urlParts = url.parse(options.url);
    const encoding = options.encoding || 'utf8';

    // Build request headers
    const headers: Record<string, string | number> = {
      'User-Agent': this.config.userAgent,
      Accept:
        'application/vnd.discogs.' +
        this.config.apiVersion +
        '.' +
        this.config.outputFormat +
        '+json,application/octet-stream',
      'Accept-Encoding': 'gzip,deflate',
      Host: urlParts.host || this.config.host,
      Connection: 'close',
      'Content-Length': 0,
    };

    // Add content headers for POST/PUT requests that contain data
    if (data) {
      if (typeof data === 'object') {
        data = JSON.stringify(data);
      }
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(data as string, 'utf8');
    }

    // Add Authorization header when authenticated (or authenticating)
    if (this.auth && (this.auth.consumerKey || this.auth.userToken)) {
      let authHeader = '';
      if (this.auth.method === 'oauth') {
        const fullUrl =
          urlParts.protocol && urlParts.host
            ? urlParts.href
            : 'https://' + this.config.host + (urlParts.path || '');
        authHeader = this.oauth().toHeader(method, fullUrl);
      } else if (this.auth.method === 'discogs') {
        authHeader = 'Discogs';
        if (this.auth.userToken) {
          authHeader += ' token=' + this.auth.userToken;
        } else if (this.auth.consumerKey) {
          authHeader +=
            ' key=' +
            this.auth.consumerKey +
            ', secret=' +
            this.auth.consumerSecret;
        }
      }
      headers['Authorization'] = authHeader;
    }

    const requestOptions: https.RequestOptions = {
      host: urlParts.host || this.config.host,
      port: urlParts.port || this.config.port,
      path: urlParts.path || undefined,
      method,
      headers,
    };

    // Settle exactly once: a request can fail on several paths (timeout, socket
    // error, decompression error) after or while the response is streaming.
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = (
      err: Error | null,
      body?: string,
      rateLimit?: RateLimit | null,
      meta?: ResponseMeta
    ): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      callback(err, body, rateLimit, meta);
    };

    const req = https
      .request(requestOptions, (res) => {
        let body = '';
        let rateLimit: RateLimit | null = null;
        const add = (chunk: Buffer | string): void => {
          body += chunk.toString();
        };

        const status = res.statusCode || 0;
        const header = (name: string): string | undefined => {
          const value = res.headers[name];
          return Array.isArray(value) ? value.join(', ') : value;
        };
        const meta: ResponseMeta = {
          status,
          headers: res.headers,
          contentType: header('content-type'),
          contentLength: header('content-length'),
          contentEncoding: header('content-encoding'),
        };

        const passData = (): void => {
          let err: DiscogsError | null = null;
          if (status > 399) {
            const match = body.match(/^\{"message": "(.+)"\}/i);
            err = new DiscogsError(
              status,
              match && match[1] ? match[1] : undefined,
              res.headers
            );
          }
          finish(err, body, rateLimit, meta);
        };

        // A response cut off mid-stream (socket reset, aborted) or a corrupt or
        // truncated compressed body emits 'error'; with no listener Node would
        // throw it as an uncaught exception.
        const fail = (err: Error): void => finish(err, undefined, rateLimit, meta);
        res.on('error', fail);

        // Find and add rate limiting when present
        const limitHeader = res.headers['x-discogs-ratelimit'];
        if (limitHeader) {
          rateLimit = {
            limit: parseInt(String(limitHeader), 10),
            used: parseInt(String(res.headers['x-discogs-ratelimit-used']), 10),
            remaining: parseInt(
              String(res.headers['x-discogs-ratelimit-remaining']),
              10
            ),
          };
        }

        switch (res.headers['content-encoding']) {
          case 'gzip': {
            const gunzip = zlib
              .createGunzip()
              .on('data', add)
              .on('end', passData)
              .on('error', fail);
            res.pipe(gunzip);
            break;
          }
          case 'deflate': {
            const inflate = zlib
              .createInflate()
              .on('data', add)
              .on('end', passData)
              .on('error', fail);
            res.pipe(inflate);
            break;
          }
          default:
            res.setEncoding(encoding);
            res.on('data', add).on('end', passData);
        }
      })
      .on('error', (err) => {
        finish(err);
      });

    const timeoutMs = this.config.timeout || 0;
    if (timeoutMs > 0) {
      // A total deadline for the request, not a socket idle timeout: a server
      // trickling bytes would never trip an idle timer.
      // Settle with the timeout error first so it wins over the socket/stream
      // errors that destroying the request triggers.
      timer = setTimeout(() => {
        finish(new RequestTimeoutError(timeoutMs));
        req.destroy();
      }, timeoutMs);
    }

    if (data) {
      req.write(data);
    }

    req.end();
    return this;
  }

  /**
   * Send a request and parse a text response to JSON.
   */
  private _request<T = unknown>(
    options: RequestOptions,
    callback?: DiscogsCallback<T>
  ): this | Promise<T> {
    const doRequest = (cb: DiscogsCallback<T>): void => {
      this._rawRequest(options, (err, data, rateLimit, meta) => {
        let parsed: unknown = data;
        if (
          data &&
          options.json &&
          typeof data === 'string' &&
          data.indexOf('<!') !== 0
        ) {
          try {
            parsed = JSON.parse(data);
          } catch (parseErr) {
            // This runs inside the response's 'end' handler: a throw here would
            // escape as an uncaught exception and the callback would never run.
            const details: InvalidJsonDetails = {
              url: options.url,
              status: meta ? meta.status : 0,
              contentType: meta?.contentType,
              contentLength: meta?.contentLength,
              contentEncoding: meta?.contentEncoding,
              bodyLength: Buffer.byteLength(data),
              bodySnippet: data.slice(0, 200),
            };
            if (err instanceof DiscogsError) {
              // Keep the HTTP-status error (e.g. a 429) so callers' retry logic
              // still sees it; just record what the body looked like.
              err.invalidJson = details;
            } else if (!err) {
              err = new InvalidJsonError(details, parseErr as Error);
            }
          }
        }
        cb(err, parsed as T, rateLimit);
      });
    };

    const prepareRequest = (cb: DiscogsCallback<T>): void => {
      // Check whether authentication is required
      if (!options.authLevel || this.authenticated(options.authLevel)) {
        if (options.queue) {
          queue.add((err) => {
            if (!err) {
              doRequest(cb);
            } else {
              cb(err);
            }
          });
        } else {
          doRequest(cb);
        }
      } else {
        cb(new AuthError());
      }
    };

    // Queue requests unless the request or the client config says otherwise
    if (!('queue' in options)) {
      options.queue = this.config.queue !== false;
    }
    // By default, expect responses to be JSON
    if (!('json' in options)) {
      options.json = true;
    }

    if (typeof callback === 'function') {
      prepareRequest(callback);
      return this;
    }
    // No callback provided? Return a Promise
    return new Promise<T>((resolve, reject) => {
      prepareRequest((err, data) => {
        if (err) {
          reject(err);
        } else {
          resolve(data as T);
        }
      });
    });
  }

  /**
   * Perform a GET request against the Discogs API.
   */
  get<T = unknown>(options: RequestOptions | string, callback: DiscogsCallback<T>): this;
  get<T = unknown>(options: RequestOptions | string): Promise<T>;
  get<T = unknown>(
    options: RequestOptions | string,
    callback?: DiscogsCallback<T>
  ): this | Promise<T> {
    const opts: RequestOptions =
      typeof options === 'string' ? { url: options } : options;
    return this._request<T>(opts, callback);
  }

  /**
   * Perform a POST request against the Discogs API.
   */
  post<T = unknown>(
    options: RequestOptions | string,
    data: Record<string, unknown> | null,
    callback: DiscogsCallback<T>
  ): this;
  post<T = unknown>(
    options: RequestOptions | string,
    data: Record<string, unknown> | null
  ): Promise<T>;
  post<T = unknown>(
    options: RequestOptions | string,
    data: Record<string, unknown> | null,
    callback?: DiscogsCallback<T>
  ): this | Promise<T> {
    const opts: RequestOptions =
      typeof options === 'string' ? { url: options } : options;
    return this._request<T>({ ...opts, method: 'POST', data }, callback);
  }

  /**
   * Perform a PUT request against the Discogs API.
   */
  put<T = unknown>(
    options: RequestOptions | string,
    data: Record<string, unknown> | null,
    callback: DiscogsCallback<T>
  ): this;
  put<T = unknown>(
    options: RequestOptions | string,
    data: Record<string, unknown> | null
  ): Promise<T>;
  put<T = unknown>(
    options: RequestOptions | string,
    data: Record<string, unknown> | null,
    callback?: DiscogsCallback<T>
  ): this | Promise<T> {
    const opts: RequestOptions =
      typeof options === 'string' ? { url: options } : options;
    return this._request<T>({ ...opts, method: 'PUT', data }, callback);
  }

  /**
   * Perform a DELETE request against the Discogs API.
   */
  delete<T = unknown>(options: RequestOptions | string, callback: DiscogsCallback<T>): this;
  delete<T = unknown>(options: RequestOptions | string): Promise<T>;
  delete<T = unknown>(
    options: RequestOptions | string,
    callback?: DiscogsCallback<T>
  ): this | Promise<T> {
    const opts: RequestOptions =
      typeof options === 'string' ? { url: options } : options;
    return this._request<T>({ ...opts, method: 'DELETE' }, callback);
  }

  /**
   * Get an instance of the Discogs OAuth class.
   */
  oauth(): DiscogsOAuth {
    return new DiscogsOAuth(this.auth);
  }

  /**
   * Expose the database functions, bound to this client.
   */
  database(): ReturnType<typeof database> {
    return database(this);
  }

  /**
   * Expose the marketplace functions, bound to this client.
   */
  marketplace(): ReturnType<typeof marketplace> {
    return marketplace(this);
  }

  /**
   * Expose the user functions, bound to this client.
   */
  user(): ReturnType<typeof user> {
    return user(this);
  }

  /**
   * Expose the inventory export functions, bound to this client.
   */
  inventoryExport(): ReturnType<typeof inventoryExport> {
    return inventoryExport(this);
  }

  /**
   * Expose the inventory upload functions, bound to this client.
   */
  inventoryUpload(): ReturnType<typeof inventoryUpload> {
    return inventoryUpload(this);
  }
}
