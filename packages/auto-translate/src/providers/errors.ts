export class ProviderConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProviderConfigError";
  }
}

export class ProviderHttpError extends Error {
  readonly status: number;
  readonly body: string;

  constructor(status: number, message: string, body = "") {
    super(message);
    this.name = "ProviderHttpError";
    this.status = status;
    this.body = body;
  }
}

export class RateLimitError extends ProviderHttpError {
  readonly retryAfterSeconds: number | null;

  constructor(status: number, message: string, retryAfterSeconds: number | null, body = "") {
    super(status, message, body);
    this.name = "RateLimitError";
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export class OutputLengthLimitError extends Error {
  constructor(message = "Model output truncated due to token limit") {
    super(message);
    this.name = "OutputLengthLimitError";
  }
}

export function isRateLimitError(error: unknown): error is RateLimitError {
  return error instanceof RateLimitError;
}

export function isOutputLengthLimitError(error: unknown): error is OutputLengthLimitError {
  return error instanceof OutputLengthLimitError;
}
