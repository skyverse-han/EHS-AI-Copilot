import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { captureCompanySession, getSessionEpoch, isCompanySessionCurrent, subscribeCompanySession } from '../../renderer/api/companySession';
import type { SessionToken } from '../../renderer/api/companySession';

type Operation = (isCurrent: () => boolean, token: SessionToken) => Promise<void>;

export function useBusinessOperation(isRelevant: () => boolean = () => true) {
  const epoch = useSyncExternalStore(subscribeCompanySession, getSessionEpoch);
  const [state, setState] = useState<{ epoch: number; busy: boolean; error: string }>();
  const mounted = useRef(false);
  const pending = useRef<SessionToken | undefined>(undefined);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (isRelevant()) return;
    setState(current => current && (current.busy || current.error)
      ? { ...current, busy: false, error: '' }
      : current);
  }, [epoch, isRelevant]);

  async function run(operation: Operation, failureLabel?: string) {
    const token = captureCompanySession();
    const isCurrent = () => mounted.current && isCompanySessionCurrent(token) && isRelevant();
    if (pending.current?.epoch === token.epoch || !isCurrent()) return;
    pending.current = token;
    setState({ epoch: token.epoch, busy: true, error: '' });
    let error = '';
    try {
      await operation(isCurrent, token);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : '请重试';
      error = failureLabel ? `${failureLabel}：${message}` : message;
    } finally {
      if (pending.current === token) pending.current = undefined;
      if (isCurrent()) setState({ epoch: token.epoch, busy: false, error });
    }
  }

  function clearError() {
    setState(current => current?.error ? { ...current, error: '' } : current);
  }

  const relevant = isRelevant();
  const busy = relevant && (pending.current?.epoch === epoch || state?.epoch === epoch && state.busy);
  return { busy, error: state?.epoch === epoch ? state.error : '', clearError, run };
}
