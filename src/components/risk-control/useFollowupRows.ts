import { useCallback, useEffect, useRef, useState } from 'react';
import { captureCompanySession, isCompanySessionCurrent } from '../../renderer/api/companySession';
import { useFollowupScope } from './RiskFollowupSelection';

// 每个已选风险拥有自己的列表。只应用此页面最后一次读取的结果。
export function useFollowupRows<Row>(riskId: number, load: (riskId: number) => Promise<Row[]>) {
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const request = useRef(0);

  const refresh = useCallback(async (isRelevant: () => boolean = () => true) => {
    if (!isRelevant()) return false;
    const token = captureCompanySession();
    const id = ++request.current;
    const isCurrent = () => id === request.current && isCompanySessionCurrent(token);
    setLoading(true);
    setError('');
    try {
      const data = await load(riskId);
      if (!isCurrent()) return false;
      setRows(data);
      return true;
    } catch (cause) {
      if (isCurrent()) setError(cause instanceof Error ? cause.message : '加载失败');
      return false;
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [riskId, load]);

  useEffect(() => {
    void refresh();
    return () => { request.current++; };
  }, [refresh]);

  return { rows, loading, error, refresh };
}

export function useFollowupMutation(refresh: (isRelevant: () => boolean) => Promise<boolean>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);
  const capture = useFollowupScope();

  async function run(write: () => Promise<void>, onSaved?: () => void) {
    if (pending.current) return;
    const isCurrent = capture();
    if (!isCurrent()) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      await write();
      if (!isCurrent()) return;
      onSaved?.();
      await refresh(isCurrent);
    } catch (cause) {
      if (isCurrent()) setError(cause instanceof Error ? cause.message : '保存失败，请重试');
    } finally {
      pending.current = false;
      if (isCurrent()) setBusy(false);
    }
  }

  return { busy, error, run };
}

