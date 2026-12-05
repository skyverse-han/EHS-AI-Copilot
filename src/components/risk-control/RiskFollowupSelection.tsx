import { translate } from '@/i18n/translate';
import React, { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { captureCompanySession, getSessionEpoch, isCompanySessionCurrent, subscribeCompanySession } from '../../renderer/api/companySession';
import { useDualPreventionStore, type Activity, type RiskItem } from '../../store/dualPreventionStore';

export const followupSelectClass = 'block w-full min-w-0 mt-1 px-3 py-2 bg-bg-darkest border border-border rounded-lg text-text-primary focus:outline-none focus:border-accent-primary';

export function useFollowupScope() {
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  return () => {
    const token = captureCompanySession();
    return () => mounted.current && isCompanySessionCurrent(token);
  };
}

type RiskSelectionProps = {
  empty?: React.ReactNode;
  children: (risk: RiskItem & { id: number }, activity: Activity) => React.ReactNode;
};

export function RiskFollowupSelection(props: RiskSelectionProps) {
  const epoch = useSyncExternalStore(subscribeCompanySession, getSessionEpoch);
  return <ActivitySelection key={epoch} {...props} />;
}

function ActivitySelection({ children, empty }: RiskSelectionProps) {
  const activities = useDualPreventionStore(state => state.activities);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const selected = activities.find(activity => activity.id === selectedId) ?? activities[0];
  return (
    <>
      <label className="block p-4 mb-3 bg-bg-dark rounded-lg text-sm text-text-secondary">
        {translate("作业活动")}
        <select
          className={followupSelectClass}
          value={selected?.id ?? ''}
          onChange={event => setSelectedId(Number(event.target.value))}
        >
          <option value="" disabled>{translate("选择作业活动")}</option>
          {activities.map(activity => <option key={activity.id} value={activity.id}>{activity.name}</option>)}
        </select>
      </label>
      {selected?.id != null
        ? <RiskSelection key={selected.id} activity={selected} empty={empty}>{children}</RiskSelection>
        : empty}
    </>
  );
}

function RiskSelection({ activity, children, empty }: RiskSelectionProps & { activity: Activity }) {
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [attempt, setAttempt] = useState(0);
  const riskItems = useDualPreventionStore(store => store.riskItems);
  const loadRiskItems = useDualPreventionStore(store => store.loadRiskItems);
  const activityId = activity.id!;
  useEffect(() => {
    const token = captureCompanySession();
    let disposed = false;
    const isCurrent = () => !disposed && isCompanySessionCurrent(token);
    void loadRiskItems(activityId, isCurrent).then(loaded => {
      if (isCurrent()) setState(loaded ? 'ready' : 'failed');
    });
    return () => { disposed = true; };
  }, [activityId, attempt, loadRiskItems]);
  const risks = state === 'ready' ? riskItems.filter(risk => risk.activityId === activityId && risk.id != null) : [];
  const selected = risks.find(risk => risk.id === selectedId);
  return (
    <>
      <label className="block p-4 mb-4 bg-bg-dark rounded-lg text-sm text-text-secondary">
        {translate("风险条目")}
        <select
          className={followupSelectClass}
          value={selected?.id ?? ''}
          onChange={event => setSelectedId(Number(event.target.value))}
          disabled={!risks.length}
        >
          <option value="">{translate("选择风险条目")}</option>
          {risks.map(risk => <option key={risk.id} value={risk.id}>{risk.hazardSource}</option>)}
        </select>
      </label>
      {state === 'loading' && <p role="status" className="motion-feedback text-text-muted">{translate("正在加载风险条目…")}</p>}
      {state === 'failed' && (
        <p className="text-red-500">
          <span role="alert">{translate("加载风险条目失败。")}</span>{' '}
          <button type="button" className="motion-control min-h-8 underline" onClick={() => { setState('loading'); setAttempt(value => value + 1); }}>{translate("重试")}</button>
        </p>
      )}
      {state === 'ready' && !risks.length && <p className="text-text-muted">{translate("此活动暂无已保存的风险条目。")}</p>}
      {selected?.id != null
        ? <React.Fragment key={selected.id}>{children({ ...selected, id: selected.id }, activity)}</React.Fragment>
        : empty}
    </>
  );
}
