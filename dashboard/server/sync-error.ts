export class SyncError extends Error {
  status: number
  extra?: Record<string, unknown>
  constructor(message: string, status = 422, extra?: Record<string, unknown>) {
    super(message)
    this.status = status
    this.extra = extra
  }
}
