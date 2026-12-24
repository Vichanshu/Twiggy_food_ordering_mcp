import { z } from "zod";
import { ERROR_STATUS, type ErrorCode, errorSchema } from "./common";
import { type Endpoint, endpoints } from "./endpoints";

const SECURITY: Record<Endpoint["auth"], object[]> = {
  none: [],
  session: [{ sessionCookie: [] }],
  user: [{ sessionCookie: [] }, { bearerToken: [] }],
  token: [{ bearerToken: [] }],
  internal: [{ bearerToken: [], serviceKey: [] }],
};

function json(schema: object, type = "application/json") {
  return { content: { [type]: { schema } } };
}

function parameters(endpoint: Endpoint) {
  const inPath = [...endpoint.path.matchAll(/\{(\w+)\}/g)].map(([, name]) => ({
    name,
    in: "path",
    required: true,
    schema: { type: "string" },
  }));
  if (!endpoint.query) return inPath;

  const query = z.toJSONSchema(endpoint.query, { io: "input" });
  const inQuery = Object.entries(query.properties ?? {}).map(([name, schema]) => ({
    name,
    in: "query",
    required: query.required?.includes(name) ?? false,
    schema,
  }));
  return [...inPath, ...inQuery];
}

function operation(endpoint: Endpoint) {
  const type = endpoint.format === "sse" ? "text/event-stream" : "application/json";
  const responses: Record<string, object> = {
    [endpoint.status]: { description: "Success", ...json(z.toJSONSchema(endpoint.response), type) },
  };
  // Any endpoint can fail unexpectedly.
  const errors: ErrorCode[] = [...endpoint.errors, "internal_error"];
  for (const code of errors) {
    const status = ERROR_STATUS[code];
    const codes = errors.filter((other) => ERROR_STATUS[other] === status);
    responses[status] = {
      description: codes.join(", "),
      ...json(z.toJSONSchema(errorSchema(codes))),
    };
  }

  return {
    summary: endpoint.summary,
    security: SECURITY[endpoint.auth],
    parameters: parameters(endpoint),
    ...(endpoint.body && {
      requestBody: { required: true, ...json(z.toJSONSchema(endpoint.body, { io: "input" })) },
    }),
    responses,
  };
}

export function buildOpenApi() {
  const paths: Record<string, Record<string, object>> = {};
  for (const endpoint of endpoints) {
    paths[endpoint.path] ??= {};
    paths[endpoint.path][endpoint.method] = operation(endpoint);
  }

  return {
    openapi: "3.1.0",
    info: { title: "Twiggy Genie API", version: "1.0.0" },
    components: {
      securitySchemes: {
        sessionCookie: { type: "apiKey", in: "cookie", name: "session" },
        bearerToken: { type: "http", scheme: "bearer" },
        serviceKey: { type: "apiKey", in: "header", name: "X-Service-Key" },
      },
    },
    paths,
  };
}
