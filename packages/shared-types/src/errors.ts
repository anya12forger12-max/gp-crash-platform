/** Canonical error codes used platform-wide (see docs/specs/02_API.md). */
export const ERROR_CODES = {
  VALIDATION_ERROR: "VALIDATION_ERROR",
  INTERNAL_ERROR: "INTERNAL_ERROR",
  UNAUTHORIZED: "UNAUTHORIZED",
  INVALID_CREDENTIALS: "INVALID_CREDENTIALS",
  FORBIDDEN: "FORBIDDEN",
  ACCOUNT_SUSPENDED: "ACCOUNT_SUSPENDED",
  NOT_FOUND: "NOT_FOUND",
  DUPLICATE: "DUPLICATE",
  IDEMPOTENCY_CONFLICT: "IDEMPOTENCY_CONFLICT",
  INSUFFICIENT_FUNDS: "INSUFFICIENT_FUNDS",
  BET_WINDOW_CLOSED: "BET_WINDOW_CLOSED",
  ROUND_CRASHED: "ROUND_CRASHED",
  BET_LIMIT: "BET_LIMIT",
  WITHDRAWAL_LIMIT: "WITHDRAWAL_LIMIT",
  INVALID_OTP: "INVALID_OTP",
  MFA_REQUIRED: "MFA_REQUIRED",
  CONSENT_REQUIRED: "CONSENT_REQUIRED",
  RATE_LIMITED: "RATE_LIMITED",
  SERVICE_UNAVAILABLE: "SERVICE_UNAVAILABLE",
} as const;

export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

export interface ApiErrorBody {
  error: {
    code: ErrorCode | string;
    message: string;
    /** Reference Aviator alias for the top-level request_id, on that surface only. */
    requestId?: string;
    details?: unknown;
    retryAfter?: number;
  };
}

export interface ApiRequestId {
  request_id: string;
}

export interface ApiErrorResponse extends ApiRequestId, ApiErrorBody {}

export interface ApiSuccessResponse<T> extends ApiRequestId {
  success: true;
  data: T;
}

export interface Paginated<T> {
  items: T[];
  nextCursor: string | null;
}