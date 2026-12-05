import { translate, translateValue } from '@/i18n/translate';
import React, { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { useRemediationStore } from '../../store/remediationStore';
import { useSafetyTrainingStore } from '../../store/safetyTrainingStore';
import CreateOrder from './CreateOrder';
import type { RemediationOrderSummary } from '../../contracts/remediation';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { toast } from '../ui/Toast';
import { useBusinessOperation } from '../ui/useBusinessOperation';
import { captureCompanySession, getSessionEpoch, isCompanySessionCurrent, subscribeCompanySession } from '../../renderer/api/companySession';
import type { SessionToken } from '../../renderer/api/companySession';
const actionLabels = { create: '创建工单', start: '开始整改', add_evidence: '添加证据', submit: '提交复查', return: '退回整改', close: '通过并关闭', remove_evidence: '移除证据' };
const labels = { open: '待整改', in_progress: '整改中', pending_review: '待复查', closed: '已关闭' };
type QueueFilter = 'all' | 'review' | 'upcoming' | 'overdue';
const queueLabels: Record<QueueFilter, string> = { all: '全部', review: '待复查', upcoming: '即将到期', overdue: '已逾期' };
function localDate(date: Date) {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}
export function isOverdue(deadline: string, status: string, now = new Date()) {
    return status !== 'closed' && Boolean(deadline) && deadline < localDate(now);
}
export function buildRemediationQueues(orders: RemediationOrderSummary[], now = new Date()) {
    const today = localDate(now);
    const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 7);
    const lastDay = localDate(end);
    const queues: Record<QueueFilter, RemediationOrderSummary[]> = { all: orders, review: [], upcoming: [], overdue: [] };
    for (const order of orders) {
        if (order.status === 'pending_review') queues.review.push(order);
        if (order.status === 'closed' || !order.deadline) continue;
        if (order.deadline < today) queues.overdue.push(order);
        else if (order.deadline <= lastDay) queues.upcoming.push(order);
    }
    // Stable sort preserves the existing relative order for equal deadlines.
    const byDeadline = (a: RemediationOrderSummary, b: RemediationOrderSummary) => a.deadline.localeCompare(b.deadline);
    queues.upcoming.sort(byDeadline);
    queues.overdue.sort(byDeadline);
    return queues;
}
export default function RemediationWorkspace() {
    const epoch = useSyncExternalStore(subscribeCompanySession, getSessionEpoch);
    return <Workspace key={epoch} />;
}
function Workspace() {
    const s = useRemediationStore();
    const [filter, setFilter] = useState<QueueFilter>('all');
    const today = localDate(new Date());
    const queues = useMemo(() => buildRemediationQueues(s.orders), [s.orders, today]);
    const [source, setSource] = useState<string | null>(null);
    const [actor, setActor] = useState('');
    const [note, setNote] = useState('');
    const [deleteTarget, setDeleteTarget] = useState<{ id: string; orderId: string; fileName: string; session: SessionToken } | null>(null);
    const operation = useBusinessOperation();
    useEffect(() => { void s.load(); }, []);
    const o = s.selected;
    const activeDeleteTarget = deleteTarget?.orderId === o?.id ? deleteTarget : null;
    const download = (id: string, orderId: string) => operation.run(async isCurrent => {
        if (useRemediationStore.getState().busy) return;
        const data = await s.read(id);
        if (!data || !isCurrent() || useRemediationStore.getState().selectedId !== orderId) return;
        const url = URL.createObjectURL(new Blob([new Uint8Array(data.bytes)]));
        const link = document.createElement('a');
        link.href = url;
        link.download = data.fileName;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        toast(translate(`已发起下载：${data.fileName}`), 'success');
    }, translate('下载失败'));

    const remove = () => {
        if (!activeDeleteTarget || !isCompanySessionCurrent(activeDeleteTarget.session) || operation.busy) return;
        const { id, orderId } = activeDeleteTarget;
        const state = useRemediationStore.getState();
        if (state.busy || state.selectedId !== orderId) return;
        setDeleteTarget(null);
        void operation.run(() => s.remove(id).then(() => undefined));
    };
    return <section className="p-4 sm:p-5 space-y-4 text-text-primary [container-type:inline-size]">
        <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg">{translate("检查与整改")}</h2>
            <button type="button" className="motion-control min-h-10 rounded border border-border px-3 hover:bg-bg-hover disabled:opacity-50"
                disabled={s.busy} onClick={() => void s.load()}>{translate("刷新")}</button>
        </div>
        {s.busy && <p role="status" className="motion-feedback text-sm text-text-secondary">{translate("正在处理整改数据…")}</p>}
        {(operation.error || s.error) && <p role="alert" className="motion-feedback text-danger">{operation.error || s.error}</p>}
        <ConfirmDialog open={!!activeDeleteTarget} title={translate("移除整改附件")}
            message={translate(`确定移除附件“${activeDeleteTarget?.fileName ?? ''}”？`)} confirmText={translate('移除')}
            onCancel={() => setDeleteTarget(null)} onConfirm={remove} />
        <h3>{translate("检查发现")}</h3>{s.executions.map(execution => (
            <div key={execution.id} className="flex flex-wrap items-center justify-between gap-2 rounded border border-border p-2">
                <span className="min-w-0 break-words">
                    {execution.sourceSnapshot.title} · {execution.result === 'issue' ? translate('发现问题') : translate('通过')} · {execution.inspector} · {execution.note}
                </span>
                {execution.result === 'issue' && <button className="motion-control min-h-9 rounded px-2 text-accent-primary hover:bg-bg-hover"
                    onClick={() => setSource(execution.id)}>{translate("创建整改工单")}</button>}
            </div>
        ))}
        {source && createPortal(<CreateOrder sourceKind="inspection" sourceId={source} onClose={() => setSource(null)} />, document.body)}
        <h3>{translate("整改工单")}</h3>
        <div role="group" aria-label={translate("整改工单筛选")} className="flex flex-wrap gap-2">
            {(Object.keys(queueLabels) as QueueFilter[]).map(key => <button type="button" key={key}
                aria-pressed={filter === key} onClick={() => setFilter(key)}
                className={`motion-control min-h-11 rounded border px-4 py-2 ${filter === key ? 'border-accent-primary bg-accent-primary/10 text-accent-primary font-medium' : 'border-border text-text-primary hover:bg-bg-hover'}`}>
                {translate(queueLabels[key])}（<span className="motion-number">{queues[key].length}</span>）
            </button>)}
        </div>
        <p className="text-xs text-text-muted">{translate("即将到期涵盖今天至未来第 7 天。到期和逾期只统计未关闭工单。")}</p>
        <div className="grid gap-4 [@container(min-width:34rem)]:grid-cols-[minmax(10rem,1fr)_minmax(0,2fr)]">
          <div key={filter} className="motion-content min-w-0 space-y-2">
            {queues[filter].length === 0 && <p role="status" className="p-3 text-text-muted">{filter === 'all' ? translate('暂无整改工单') : translate(`暂无${queueLabels[filter]}工单`)}</p>}
            {queues[filter].map(x => <button type="button" aria-pressed={s.selectedId === x.id}
                className="motion-control block w-full rounded border border-border p-3 text-left hover:bg-bg-hover aria-pressed:border-accent-primary aria-pressed:bg-accent-primary/10"
                key={x.id} onClick={() => { setActor(''); setNote(''); setDeleteTarget(null); operation.clearError(); void s.select(x.id); }}>
                <span className="block break-words">{translateValue(x.title)} · {translate(labels[x.status])}{isOverdue(x.deadline, x.status) && translate(' · 已逾期')}</span>
                <span className="block mt-1 text-sm text-text-muted">{translate("截止日期：")}{x.deadline || translate('未设置')}</span>
                <span className="block text-sm text-text-muted break-words">{translate("负责人：")}{x.responsiblePerson}</span>
            </button>)}
        </div>{o && <div className="motion-content min-w-0 space-y-3" key={o.id}><h3 className="break-words">{translateValue(o.title)} · <span key={o.status} className="motion-feedback inline-block">{translate(labels[o.status])}</span></h3>
        <button type="button" className="motion-control min-h-9 px-3 text-xs border border-border rounded text-accent-primary hover:bg-bg-hover"
            onClick={() => useSafetyTrainingStore.getState().setPrefill({
                source: { kind: 'remediation', id: o.id }, topic: translate(`${o.title}安全培训`),
            })}>{translate("发起安全培训")}</button>
        <p>{o.description}</p><p>{translate("负责人：")}{o.responsiblePerson} {translate("· 期限：")}{o.deadline}</p><p>{translate("方案：")}{o.plan}</p><h4>{translate("来源快照")}</h4><p>{o.sourceSnapshot.title}</p><p className="whitespace-pre-wrap break-words">{o.sourceSnapshot.content}</p>
        <h4>{translate("附件")}</h4>
        {o.evidence.map(e => <div key={e.id}>
            <button disabled={s.busy || operation.busy} onClick={() => void download(e.id, o.id)}>{e.fileName} ({e.byteSize}{translate("字节)")}</button> · {e.note}
            {['open', 'in_progress'].includes(o.status) && <button disabled={s.busy || operation.busy}
                aria-label={translate(`移除附件 ${e.fileName}`)} onClick={() => setDeleteTarget({ id: e.id, orderId: o.id, fileName: e.fileName, session: captureCompanySession() })}>{translate("移除")}</button>}
        </div>)}
        {['open', 'in_progress'].includes(o.status) && <label>{translate("添加证据（最多20MB）")}<input type="file" className="block max-w-full" disabled={s.busy || operation.busy} onChange={(event) => {
            const input = event.currentTarget;
            const file = input.files?.[0];
            if (!file || useRemediationStore.getState().busy) return;
            input.value = '';
            void operation.run(async isCurrent => {
                if (await s.attach(file, note) && isCurrent()) toast(translate('整改证据已保存'), 'success');
            });
        }}/></label>}{o.status !== 'closed' && <><label className="block">{o.status === 'pending_review' ? translate('复查人') : translate('操作人')}<input aria-label={translate("操作人")} value={actor} onChange={e => setActor(e.target.value)} className="block bg-bg-card border border-border"/></label><label className="block">{translate("完成／复查说明")}<textarea aria-label={translate("操作说明")} value={note} onChange={e => setNote(e.target.value)} className="block w-full bg-bg-card border border-border"/></label></>}{(o.status === 'open' ? ['start'] : o.status === 'in_progress' ? ['submit'] : o.status === 'pending_review' ? ['close', 'return'] : []).map((a: 'start' | 'submit' | 'close' | 'return') => <button className="motion-content motion-control mr-3 min-h-10 border border-border rounded px-2 hover:bg-bg-hover disabled:opacity-50" key={a} disabled={s.busy || !actor.trim() || (a !== 'start' && !note.trim()) || (a === 'submit' && !o.evidence.length)} onClick={async () => { if (await s.transition(a, actor, note))
        setNote(''); }}>{{ start: translate('开始整改'), submit: translate('提交复查'), close: translate('通过并关闭'), return: translate('退回整改') }[a]}</button>)}<h4>{translate("操作历史")}</h4>{o.events.map(e => <p key={e.id}>{new Date(e.createdAt).toLocaleString()} · {e.actor} · {translate(actionLabels[e.action] || e.action)} · {translateValue(e.note)}</p>)}<p className="text-xs text-text-muted">{translate("关闭工单不会自动变更法规合规评价。")}</p></div>}</div></section>;
}

