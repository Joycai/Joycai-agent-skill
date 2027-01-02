export type SyncErrorCode =
  | 'MISSING_MANIFEST'
  | 'VERSION_CONFLICT'
  | 'DUPLICATE_SAMPLE'
  | 'INVALID_INPUT'
  | 'UPSTREAM_ERROR'
  | 'NOT_FOUND'
  | 'FORBIDDEN'
  | 'CONFLICT'
  | 'WORKSPACE_CHANGED'

export class SyncError extends Error {
  status: number
  code?: SyncErrorCode
  extra?: Record<string, unknown>
  constructor(
    message: string,
    status = 422,
    extra?: Record<string, unknown>,
    code?: SyncErrorCode,
  ) {
    super(message)
    this.status = status
    this.extra = extra
    this.code = code
  }
}
