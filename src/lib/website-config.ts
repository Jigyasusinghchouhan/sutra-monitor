export const HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"] as const;

export type WebsiteOptions = {
  method: string; acceptedStatusCodes: string; followRedirects: boolean; ignoreTlsErrors: boolean;
  keyword: string; keywordType: "contains" | "not_contains"; jsonPath: string; jsonExpectedValue: string;
  headersText: string; body: string; authUsername: string; authPassword: string;
};

export const DEFAULT_WEBSITE_OPTIONS: WebsiteOptions = {
  method: "GET", acceptedStatusCodes: "200-299", followRedirects: true, ignoreTlsErrors: false,
  keyword: "", keywordType: "contains", jsonPath: "", jsonExpectedValue: "",
  headersText: "", body: "", authUsername: "", authPassword: "",
};

export function websiteOptionsFromConfig(config: Record<string, unknown>): WebsiteOptions {
  return {
    method: String(config.method ?? "GET"),
    acceptedStatusCodes: String(config.acceptedStatusCodes ?? "200-299"),
    followRedirects: config.followRedirects !== false,
    ignoreTlsErrors: Boolean(config.ignoreTlsErrors),
    keyword: String(config.keyword ?? ""),
    keywordType: (config.keywordType as "contains" | "not_contains") ?? "contains",
    jsonPath: String(config.jsonPath ?? ""),
    jsonExpectedValue: String(config.jsonExpectedValue ?? ""),
    headersText: config.headers ? JSON.stringify(config.headers, null, 2) : "",
    body: String(config.body ?? ""),
    authUsername: String(config.authUsername ?? ""),
    authPassword: "",
  };
}

/** Builds the full website check config (Uptime-Kuma-style: method, headers, body, status-code
 * ranges, redirects, TLS, keyword, JSON assertion, basic auth) from the form state. Returns an
 * error instead of a config if the custom-headers JSON doesn't parse. */
export function buildWebsiteConfig(url: string, options: WebsiteOptions): { config?: Record<string, unknown>; error?: string } {
  let headers: Record<string, string> | undefined;
  if (options.headersText.trim()) {
    try {
      const parsed = JSON.parse(options.headersText);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
      headers = parsed;
    } catch {
      return { error: "Headers must be valid JSON, e.g. {\"X-Api-Key\": \"secret\"}" };
    }
  }
  const config: Record<string, unknown> = {
    url, method: options.method, acceptedStatusCodes: options.acceptedStatusCodes || "200-299",
    followRedirects: options.followRedirects, ignoreTlsErrors: options.ignoreTlsErrors, timeoutMs: 10000,
  };
  if (headers && Object.keys(headers).length > 0) config.headers = headers;
  if (options.body) config.body = options.body;
  if (options.keyword) { config.keyword = options.keyword; config.keywordType = options.keywordType; }
  if (options.jsonPath) { config.jsonPath = options.jsonPath; config.jsonExpectedValue = options.jsonExpectedValue; }
  if (options.authUsername) { config.authUsername = options.authUsername; config.authPassword = options.authPassword; }
  return { config };
}
