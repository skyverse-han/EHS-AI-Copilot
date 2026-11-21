/**
 * Company session fencing for main-process IPC.
 *
 * A renderer request carries the company/revision that it observed.  The
 * request is admitted only while that session is still current.  Company
 * transitions wait for admitted requests to finish before the database is
 * closed, so an old request cannot continue against a newly opened database.
 */

export interface CompanySession {
  companyId: string | null;
  revision: number;
}

export interface SessionMetadata extends CompanySession {
  /** Marker used by preload; prevents accidental stripping of user payloads. */
  __session: true;
}

export type SessionGateErrorCode =
  | 'SESSION_STALE'
  | 'COMPANY_SWITCH_IN_PROGRESS';

export class SessionGateError extends Error {
  public readonly code: SessionGateErrorCode;
  public readonly details: { expected: CompanySession; received?: CompanySession };

  constructor(
    code: SessionGateErrorCode,
    message: string,
    expected: CompanySession,
    received?: CompanySession,
  ) {
    super(message);
    this.name = 'SessionGateError';
    this.code = code;
    this.details = { expected, received };
  }
}

export function isSessionMetadata(value: unknown): value is SessionMetadata {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<SessionMetadata>;
  return candidate.__session === true
    && (typeof candidate.companyId === 'string' || candidate.companyId === null)
    && Number.isInteger(candidate.revision)
    && (candidate.revision as number) >= 0;
}

export function makeSessionMetadata(session: CompanySession): SessionMetadata {
  return { __session: true, companyId: session.companyId, revision: session.revision };
}

/** Channels that are allowed to inspect or change the session while a
 * transition is in progress.  Database-backed business requests remain
 * fenced by the gate. */
export const SESSION_CONTROL_CHANNELS = new Set([
  'get-company-session',
  'get-startup-state',
  'needs-setup',
  'get-company-config',
  'get-active-company',
  'scan-company-data',
  'validate-company-data',
  'show-open-dialog',
  'show-save-dialog',
  'show-message-box',
  'switch-company',
  'create-company',
  'recover-company',
  'delete-company',
  'update-company-data-path',
  'restore-backup-as-company',
]);

export const SESSION_TRANSITION_CHANNELS = new Set([
  'switch-company',
  'create-company',
  'recover-company',
  'delete-company',
  'update-company-data-path',
  'restore-backup-as-company',
]);

export interface SessionLease {
  requestId: number;
  release: () => void;
}

interface ActiveRequest {
  cancel?: () => void;
}

export class SessionGate {
  private session: CompanySession = { companyId: null, revision: 0 };
  private transitioning = false;
  private readonly activeRequests = new Map<number, ActiveRequest>();
  private nextRequestId = 1;

  getSession(): CompanySession {
    return { ...this.session };
  }

  /** Set the initial startup context without artificially incrementing it. */
  initialize(companyId: string | null, revision = 0): CompanySession {
    if (this.transitioning || this.activeRequests.size > 0) {
      throw new Error('公司会话只能在没有活动请求时初始化');
    }
    this.session = { companyId, revision: Math.max(0, Math.floor(revision)) };
    return this.getSession();
  }

  isTransitioning(): boolean {
    return this.transitioning;
  }

  /**
   * Admit one request and return its release function.  Requests without
   * metadata are legacy callers; they are fenced to the current context but
   * remain source-compatible with the old IPC signatures.
   */
  assertCurrent(received?: CompanySession): void {
    const expected = this.getSession();
    if (this.transitioning) {
      throw new SessionGateError(
        'COMPANY_SWITCH_IN_PROGRESS',
        '公司正在切换，请稍后重试',
        expected,
        received,
      );
    }

    if (!received || (
      received.revision !== expected.revision
      || received.companyId !== expected.companyId
    )) {
      throw new SessionGateError(
        'SESSION_STALE',
        '公司会话已变更，请刷新当前数据后重试',
        expected,
        received,
      );
    }
  }

  enter(received?: CompanySession, cancel?: () => void): SessionLease {
    this.assertCurrent(received);
    const requestId = this.nextRequestId++;
    this.activeRequests.set(requestId, { cancel });

    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      this.activeRequests.delete(requestId);
    };
    return { requestId, release };
  }

  /**
   * Fence the process, drain current requests, execute the transition, then
   * publish the next session.  The callback must close/reopen the DB and make
   * any config changes atomically from the caller's perspective.
   */
  async transition<T>(
    nextCompanyId: string | null | (() => string | null),
    operation: () => Promise<T> | T,
    timeoutMs = 30_000,
  ): Promise<T> {
    if (this.transitioning) {
      throw new SessionGateError(
        'COMPANY_SWITCH_IN_PROGRESS',
        '公司正在切换，请稍后重试',
        this.getSession(),
      );
    }

    this.transitioning = true;
    try {
      this.cancelRequests();
      await this.waitForRequestsToDrain(0, timeoutMs);
      const result = await operation();
      this.session = {
        companyId: typeof nextCompanyId === 'function' ? nextCompanyId() : nextCompanyId,
        revision: this.session.revision + 1,
      };
      return result;
    } finally {
      this.transitioning = false;
    }
  }

  /**
   * Acquire an exclusive maintenance window from inside an already admitted
   * IPC request.  The caller itself contributes one active request, so the
   * drain waits until only that caller remains.  New requests are rejected
   * while the window is held.
   */
  async beginExclusive(ownerRequestId?: number, timeoutMs = 30_000): Promise<(nextCompanyId?: string | null) => void> {
    if (this.transitioning) {
      throw new SessionGateError(
        'COMPANY_SWITCH_IN_PROGRESS',
        '公司正在切换，请稍后重试',
        this.getSession(),
      );
    }
    this.transitioning = true;
    try {
      this.cancelRequests(ownerRequestId);
      await this.waitForRequestsToDrain(ownerRequestId === undefined ? 0 : 1, timeoutMs);
    } catch (error) {
      this.transitioning = false;
      throw error;
    }
    let released = false;
    return (...nextSession: [] | [string | null]) => {
      if (released) return;
      released = true;
      if (nextSession.length > 0) {
        this.session = { companyId: nextSession[0], revision: this.session.revision + 1 };
      }
      this.transitioning = false;
    };
  }

  private cancelRequests(exceptRequestId?: number): void {
    for (const [requestId, request] of this.activeRequests) {
      if (requestId !== exceptRequestId) {
        try { request.cancel?.(); } catch {}
      }
    }
  }

  private waitForRequestsToDrain(maxActive = 0, timeoutMs = 30_000): Promise<void> {
    if (this.activeRequests.size <= maxActive) return Promise.resolve();
    const startedAt = Date.now();
    return new Promise((resolve, reject) => {
      const check = () => {
        if (this.activeRequests.size <= maxActive) {
          resolve();
          return;
        }
        if (Date.now() - startedAt >= timeoutMs) {
          // Keep the old company active if a handler failed to stop. Switching
          // under a late write would be less safe than rejecting the switch.
          reject(new SessionGateError(
            'COMPANY_SWITCH_IN_PROGRESS',
            '等待当前请求结束超时，已取消公司切换',
            this.getSession(),
          ));
          return;
        }
        setTimeout(check, 10);
      };
      check();
    });
  }
}

export const companySessionGate = new SessionGate();
