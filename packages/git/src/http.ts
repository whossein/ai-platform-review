/**
 * Minimal HTTP transport abstraction for git providers.
 *
 * Providers depend on this interface, never on `fetch` directly, so they are
 * fully testable offline with a fake transport (ADR-0002 dependency-inversion
 * style). `FetchHttpClient` is the production implementation backed by the
 * global `fetch`.
 */

import type { AsyncResult, PlatformError } from "@ai-review/core";

export interface HttpRequest {
  readonly method: "GET" | "POST" | "PUT" | "DELETE";
  readonly url: string;
  readonly headers?: Readonly<Record<string, string>>;
  /** JSON body; serialized by the client. */
  readonly body?: unknown;
}

export interface HttpResponse {
  readonly status: number;
  readonly body: unknown;
  readonly headers?: Readonly<Record<string, string>> | undefined;
}

export interface HttpClient {
  send(req: HttpRequest): AsyncResult<HttpResponse>;
}

function httpError(
  code: string,
  message: string,
  cause?: unknown,
): PlatformError {
  return {
    category: "provider",
    code,
    message,
    ...(cause !== undefined ? { cause } : {}),
  };
}

/** Production HTTP client backed by the global `fetch`. */
export class FetchHttpClient implements HttpClient {
  constructor(private readonly fetchImpl: typeof fetch = fetch) {}

  async send(req: HttpRequest): AsyncResult<HttpResponse> {
    try {
      const res = await this.fetchImpl(req.url, {
        method: req.method,
        redirect: "error",
        headers: {
          "content-type": "application/json",
          ...req.headers,
        },
        ...(req.body !== undefined ? { body: JSON.stringify(req.body) } : {}),
      });
      const text = await res.text();
      let body: unknown = undefined;
      if (text.length > 0) {
        try {
          body = JSON.parse(text);
        } catch {
          body = text; // non-JSON response; pass through as text
        }
      }
      const headers: Record<string, string> = {};
      if (res.headers && typeof res.headers.forEach === "function") {
        res.headers.forEach((value, key) => {
          headers[key.toLowerCase()] = value;
        });
      }
      return { ok: true, value: { status: res.status, body, headers } };
    } catch (cause) {
      return {
        ok: false,
        error: httpError(
          "http.request_failed",
          `request to ${req.url} failed`,
          cause,
        ),
      };
    }
  }
}

// Only the operator chooses the service receiving GitLab requests.
export function gitlabBase(target: string): string {
  const base = new URL(process.env.GITLAB_BASE_URL || "https://gitlab.com");
  const requested = new URL(target);
  if (!["https:", "http:"].includes(base.protocol) || requested.origin !== base.origin ||
      requested.username || requested.password || base.username || base.password) {
    throw new Error("GitLab destination not permitted by server policy");
  }
  return base.origin + base.pathname.replace(/\/+$/, "");
}
