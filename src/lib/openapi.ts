// Builds the OpenAPI 3.1 document from the checked-in registry (src/lib/api-registry.ts). Pure; unit-tested.
import { scopeAllows } from "@/lib/api-token-core";
import type { ApiOperation } from "@/lib/api-registry";

type Json = Record<string, unknown>;

export function buildOpenApi(ops: readonly ApiOperation[], options: { version: string; serverUrl: string }): Json {
  const paths: Record<string, Record<string, Json>> = {};
  for (const o of ops) {
    const params: Json[] = [...o.path.matchAll(/\{(\w+)\}/g)].map((m) => ({ name: m[1], in: "path", required: true, schema: { type: "string", format: "uuid" } }));
    for (const q of o.query ?? []) params.push({ name: q, in: "query", required: false, schema: { type: "string" } });
    const scopes = (["read", "write"] as const).filter((s) => scopeAllows(s, o.permission));
    const operation: Json = {
      operationId: `${o.method.toLowerCase()}${o.path.replace(/\{(\w+)\}/g, "_by_$1").replace(/[^A-Za-z0-9_]+/g, "_")}`,
      summary: o.summary,
      tags: [o.tag],
      security: [{ bearerAuth: scopes }],
      "x-required-permission": o.permission,
      ...(params.length ? { parameters: params } : {}),
      ...(o.body ? { requestBody: { required: true, content: { "application/json": { schema: { type: "object" } } } } } : {}),
      responses: {
        "200": { description: "Success", content: { "application/json": { schema: { type: "object" } } } },
        "401": { description: "Missing, invalid, expired or revoked token", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
        "403": { description: "Token scope or the owner's role does not allow this operation", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
        "429": { description: "Rate limited" },
      },
    };
    (paths[o.path] ??= {})[o.method.toLowerCase()] = operation;
  }
  return {
    openapi: "3.1.0",
    info: {
      title: "Sutra Monitor API",
      version: options.version,
      description: "Personal-API-token accessible endpoints. Create a token under Profile > API tokens and send `Authorization: Bearer sutra_pat_...`. Responses are JSON; exact shapes follow the application's TypeScript types (src/lib/api-types.ts). Best-effort description: see docs/API.md.",
      license: { name: "Apache-2.0", identifier: "Apache-2.0" },
    },
    servers: [{ url: options.serverUrl }],
    tags: [...new Set(ops.map((o) => o.tag))].map((name) => ({ name })),
    paths,
    components: {
      securitySchemes: { bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "sutra_pat_<43 chars>", description: "Personal API token. Scopes: read, write." } },
      schemas: { Error: { type: "object", properties: { error: { type: "string" }, code: { type: "string" } }, required: ["error"] } },
    },
  };
}
