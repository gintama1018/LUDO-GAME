import type { ErrorCode } from '@ludo/shared';

export class AppError extends Error {
  public readonly code: ErrorCode;
  public readonly statusCode: number;

  public constructor(code: ErrorCode, message: string, statusCode: number) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export class LedgerError extends Error {
  public readonly code:
    | 'UNBALANCED_TRANSFER'
    | 'INVALID_AMOUNT'
    | 'INSUFFICIENT_COINS'
    | 'WALLET_NOT_FOUND'
    | 'INVALID_IDEMPOTENCY_KEY'
    | 'CONFLICT';
  public readonly statusCode: number;

  public constructor(code: LedgerError['code'], message: string, statusCode: number) {
    super(message);
    this.name = 'LedgerError';
    this.code = code;
    this.statusCode = statusCode;
  }
}
