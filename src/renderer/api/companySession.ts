export interface CompanySession {
  companyId: string | null;
  revision: number;
}

export interface SessionToken extends CompanySession {
  epoch: number;
}

type ResetRegistration = { reset: () => void };
type ZustandSetter<T> = (
  partial: T | Partial<T> | ((state: T) => T | Partial<T>),
  replace?: boolean,
) => void;

export class StaleCompanySessionError extends Error {
  constructor() {
    super('企业会话已变化，已忽略旧请求结果');
    this.name = 'StaleCompanySessionError';
  }
}

export class IpcRequestError extends Error {
  readonly code?: string;

  constructor(error: string, code?: string) {
    super(error || 'IPC 操作失败');
    this.name = 'IpcRequestError';
    this.code = code;
  }
}

let activeSession: CompanySession = { companyId: null, revision: 0 };
let sessionEpoch = 0;
let initialized = false;
const resetters = new Map<string, ResetRegistration>();
const sessionListeners = new Set<(session: CompanySession) => void>();

export function registerCompanyStoreReset(name: string, reset: () => void): () => void {
  resetters.set(name, { reset });
  return () => {
    if (resetters.get(name)?.reset === reset) resetters.delete(name);
  };
}

export function captureCompanySession(): SessionToken {
  return { ...activeSession, epoch: sessionEpoch };
}

export function getCurrentCompanySession(): CompanySession {
  return { ...activeSession };
}

export function isCompanySessionCurrent(token: SessionToken): boolean {
  return token.epoch === sessionEpoch
    && token.revision === activeSession.revision
    && token.companyId === activeSession.companyId;
}

export function createCompanySessionSetter<T>(
  set: ZustandSetter<T>,
  token: SessionToken,
): ZustandSetter<T> {
  return (partial, replace) => {
    if (isCompanySessionCurrent(token)) set(partial, replace);
  };
}

/** Bind all IPC calls made by an async store action to its start session. */
export function getCompanyScopedAPI<T extends object>(
  api: T | null | undefined,
  token: SessionToken,
  options: { allowUserCanceled?: boolean } = {},
): T {
  if (!api) throw new Error('Electron API 未加载');

  // contextBridge objects can expose frozen, non-configurable function properties.
  // Returning wrapped functions from a Proxy whose target is that object violates
  // the Proxy get invariant. Build an independent facade and wrap its own methods.
  const facade = Object.create(Object.getPrototypeOf(api)) as T;
  const wrapMethod = (member: Function) => async (...args: unknown[]) => {
    if (!isCompanySessionCurrent(token)) throw new StaleCompanySessionError();
    const result = await Reflect.apply(member, api, args);
    if (!isCompanySessionCurrent(token)) throw new StaleCompanySessionError();
    if (result && typeof result === 'object' && 'success' in result && result.success === false) {
      if (options.allowUserCanceled && result.code === 'USER_CANCELED') return result;
      const message = typeof result.error === 'string' ? result.error : 'IPC 操作失败';
      throw new IpcRequestError(message, typeof result.code === 'string' ? result.code : undefined);
    }
    return result;
  };

  for (const property of Reflect.ownKeys(api)) {
    const descriptor = Object.getOwnPropertyDescriptor(api, property);
    if (!descriptor) continue;

    if ('value' in descriptor) {
      const value = typeof descriptor.value === 'function'
        ? wrapMethod(descriptor.value)
        : descriptor.value;
      Object.defineProperty(facade, property, {
        configurable: true,
        enumerable: descriptor.enumerable,
        writable: true,
        value,
      });
      continue;
    }

    Object.defineProperty(facade, property, {
      configurable: true,
      enumerable: descriptor.enumerable,
      get: descriptor.get
        ? () => {
          const value = Reflect.get(api, property, api);
          return typeof value === 'function' ? wrapMethod(value) : value;
        }
        : undefined,
      set: descriptor.set ? (value: unknown) => Reflect.set(api, property, value, api) : undefined,
    });
  }

  return facade;
}

export function subscribeCompanySession(listener: (session: CompanySession) => void): () => void {
  sessionListeners.add(listener);
  return () => sessionListeners.delete(listener);
}

function isCompanySession(value: unknown): value is CompanySession {
  if (!value || typeof value !== 'object') return false;
  const session = value as Partial<CompanySession>;
  return (typeof session.companyId === 'string' || session.companyId === null)
    && Number.isInteger(session.revision)
    && (session.revision as number) >= 0;
}

/**
 * Applies authoritative main-process session state. The epoch is advanced before
 * reset callbacks run, so any already-pending renderer operation is fenced out.
 */
export async function applyCompanySession(session: CompanySession): Promise<CompanySession> {
  if (!isCompanySession(session)) throw new Error('主进程返回了无效的企业会话');

  // Ignore a delayed session snapshot. Revisions are monotonic for the app life.
  if (session.revision < activeSession.revision) return getCurrentCompanySession();

  const changed = session.companyId !== activeSession.companyId
    || session.revision !== activeSession.revision;
  if (!changed) {
    initialized = true;
    return getCurrentCompanySession();
  }

  activeSession = { companyId: session.companyId, revision: session.revision };
  sessionEpoch += 1;
  initialized = true;

  const resetErrors: unknown[] = [];
  for (const { reset } of resetters.values()) {
    try {
      reset();
    } catch (error) {
      resetErrors.push(error);
    }
  }
  if (resetErrors.length) {
    console.error('切换企业后重置 renderer stores 失败:', resetErrors);
  }

  const snapshot = getCurrentCompanySession();
  for (const listener of sessionListeners) listener(snapshot);
  return snapshot;
}

export async function initializeCompanySession(): Promise<CompanySession> {
  if (initialized) return getCurrentCompanySession();
  const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
  if (!api?.getCompanySession) throw new Error('主进程企业会话 API 不可用');
  const result = await api.getCompanySession();
  if (!result?.success || !result.data) {
    throw new Error(result?.error || '读取企业会话失败');
  }
  return applyCompanySession(result.data);
}

export async function refreshCompanySession(): Promise<CompanySession> {
  const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
  if (!api?.getCompanySession) throw new Error('主进程企业会话 API 不可用');
  const result = await api.getCompanySession();
  if (!result?.success || !result.data) {
    throw new Error(result?.error || '刷新企业会话失败');
  }
  return applyCompanySession(result.data);
}

export function getSessionEpoch(): number {
  return sessionEpoch;
}
