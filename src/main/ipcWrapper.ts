import log from 'electron-log';

export enum ErrorCode {
  DB_NOT_READY = 'DB_NOT_READY',
  DATABASE_ERROR = 'DATABASE_ERROR',
  FILE_NOT_FOUND = 'FILE_NOT_FOUND',
  INVALID_PARAMS = 'INVALID_PARAMS',
  PERMISSION_DENIED = 'PERMISSION_DENIED',
  USER_CANCELED = 'USER_CANCELED',
}

export class AppError extends Error {
  public readonly code: ErrorCode;
  public readonly details?: any;

  constructor(code: ErrorCode, message: string, details?: any) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.details = details;
  }
}

const SYSTEM_ERROR_MESSAGES: Record<string, string> = {
  SQLITE_ERROR: '数据库操作失败，请重试',
  SQLITE_BUSY: '数据库繁忙，请稍后重试',
  SQLITE_CONSTRAINT: '数据约束冲突，请检查输入',
  ENOENT: '文件不存在，请检查文件路径',
  EACCES: '权限不足，无法访问该文件',
  ENOSPC: '磁盘空间不足',
};

function formatErrorMessage(error: any): string {
  if (error instanceof AppError) {
    return error.message;
  }
  if (error.code && SYSTEM_ERROR_MESSAGES[error.code]) {
    return SYSTEM_ERROR_MESSAGES[error.code];
  }
  return error.message || '操作失败';
}

export function wrapIpcHandler<T = any>(
  channel: string,
  handler: (event: any, ...args: any[]) => Promise<T> | T
) {
  return async (event: any, ...args: any[]): Promise<
    | { success: true; data: T }
    | { success: false; error: string }
  > => {
    try {
      const result = await handler(event, ...args);
      return { success: true, data: result };
    } catch (error: any) {
      if (error instanceof AppError && error.code === ErrorCode.USER_CANCELED) {
        return { success: false, error: error.message };
      }
      log.error(`[IPC] ${channel} 失败:`, error);
      return { success: false, error: formatErrorMessage(error) };
    }
  };
}
