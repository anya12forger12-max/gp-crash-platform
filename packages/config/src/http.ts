import { ERROR_CODES, type ApiErrorResponse } from "@gp/shared-types";

/**
 * Structural shape of the Fastify app this helper needs.
 *
 * It is deliberately structural rather than `FastifyInstance`: the shared
 * package is consumed by services on Fastify 4 and by services already moved to
 * Fastify 5, and those two major versions have incompatible `FastifyInstance`
 * types even though the surface used here is identical. Typing the parameter
 * structurally keeps one implementation working for both.
 */
export interface ErrorHandlerHost {
  setErrorHandler: (
    handler: (error: any, request: { method: string; url: string; id: string | number }, reply: { code: (statusCode: number) => { send: (body: unknown) => unknown } }) => void,
  ) => unknown;
  log: {
    error: (obj: unknown, msg?: string) => void;
    warn: (obj: unknown, msg?: string) => void;
  };
}

/**
 * A single place where an unexpected error becomes a response.
 *
 * Before this existed, no service in the platform set an error handler, so any
 * thrown error reached the client as Fastify's default 500 -- which includes the
 * underlying driver's own `code` and `message`. A cross-service test caught that
 * a non-uuid `referenceId` produced:
 *
 *   {"statusCode":500,"code":"22P02","error":"Internal Server Error",
 *    "message":"invalid input syntax for type uuid: \"it-fund-7\""}
 *
 * That is a Postgres error code, a column type and the offending value handed to
 * whoever called the service. On the internal routes -- which authenticate with a
 * shared service token -- that is a schema and error-code disclosure, and it turns
 * a bad input into a 500 instead of the 400 it should be, so a caller cannot
 * distinguish "you sent nonsense" from "we are broken".
 *
 * So: log the real error server-side with its stack, and return a stable envelope
 * that says only that it failed. The request id is echoed so an operator can join
 * a user report to the log line, which is the entire legitimate purpose.
 */
export function registerErrorHandler(app: ErrorHandlerHost): void {
  app.setErrorHandler((error: Error & { statusCode?: number }, request, reply) => {
    // 4xx is a client's problem and is logged at warn; 5xx is ours and is logged
    // with the stack. Neither distinction is allowed to change the response body.
    const status = typeof error.statusCode === "number" && error.statusCode >= 400 && error.statusCode < 500
      ? error.statusCode
      : 500;
    const log = status >= 500 ? app.log.error.bind(app.log) : app.log.warn.bind(app.log);
    log({ err: error, method: request.method, url: request.url, requestId: request.id }, "request failed");

    /**
     * Under test, also write the failure to stderr, because a test runner only surfaces
     * stderr and Fastify's default logger writes to stdout -- which it swallows.
     *
     * This is not cosmetic. An unhandled 500 while debugging a test was *completely*
     * invisible: the response body is deliberately generic ("internal error", by the
     * design above), so nothing said what had thrown. That turned one intermittent
     * money-path failure into three wrong diagnoses in a row, because each guess could be
     * neither confirmed nor refuted from anything the harness showed.
     *
     * Production is unaffected: the condition is the test environment, and stdout there is
     * collected normally.
     */
    if (status >= 500 && process.env.NODE_ENV === "test") {
      process.stderr.write(
        `[${request.id}] ${request.method} ${request.url} failed: ` +
          `${error?.stack ?? error?.message ?? String(error)}\n`,
      );
    }

    const body: ApiErrorResponse = {
      request_id: String(request.id ?? ""),
      error: {
        code: status >= 500 ? ERROR_CODES.INTERNAL_ERROR : (error as { code?: string }).code ?? ERROR_CODES.VALIDATION_ERROR,
        message: status >= 500 ? "internal error" : error.message,
      },
    };
    void reply.code(status).send(body);
  });
}
