import React, { useEffect, useMemo, useState } from 'react';
import { useRemediationStore } from '../../store/remediationStore';
import { useCompanyStore } from '../../store/companyStore';
import { useSafetyTrainingStore } from '../../store/safetyTrainingStore';
import CreateOrder from './CreateOrder';
import type { RemediationOrderSummary } from '../../contracts/remediation';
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
export default function RemediationWorkspace() { const company = useCompanyStore(s => s.activeCompany?.id); return <Workspace key={company || 'none'}/>; }
function Workspace() {
    const s = useRemediationStore();
    const [filter, setFilter] = useState<QueueFilter>('all');
    const today = localDate(new Date());
    const queues = useMemo(() => buildRemediationQueues(s.orders), [s.orders, today]);
    const [source, setSource] = useState<string | null>(null);
    const [actor, setActor] = useState('');
    const [note, setNote] = useState('');
    useEffect(() => { void s.load(); }, []);
    const o = s.selected;
    const download = async (id: string) => { const data = await s.read(id); if (!data)
        return; const url = URL.createObjectURL(new Blob([new Uint8Array(data.bytes)])); const a = document.createElement('a'); a.href = url; a.download = data.fileName; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); };
    return <section className="p-5 space-y-4 text-text-primary"><h2 className="text-lg">检查与整改</h2><button disabled={s.busy} onClick={() => void s.load()}>刷新</button>{s.error && <p role="alert" className="text-danger">{s.error}</p>}<h3>检查发现</h3>{s.executions.map(x => <div key={x.id} className="p-2 border border-border">{x.sourceSnapshot.title} · {x.result === 'issue' ? '发现问题' : '通过'} · {x.inspector} · {x.note}{x.result === 'issue' && <button onClick={() => setSource(x.id)}>创建整改工单</button>}</div>)}{source && <CreateOrder sourceKind="inspection" sourceId={source} onClose={() => setSource(null)}/>}<h3>整改工单</h3>
        <div role="group" aria-label="整改工单筛选" className="flex flex-wrap gap-2">
            {(Object.keys(queueLabels) as QueueFilter[]).map(key => <button type="button" key={key}
                aria-pressed={filter === key} onClick={() => setFilter(key)}
                className={`min-h-[44px] px-4 py-2 rounded border focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent-primary ${filter === key ? 'border-accent-primary bg-bg-card text-accent-primary font-medium' : 'border-border text-text-primary'}`}>
                {queueLabels[key]}（{queues[key].length}）
            </button>)}
        </div>
        <p className="text-xs text-text-muted">即将到期涵盖今天至未来第 7 天。到期和逾期只统计未关闭工单。</p>
        <div className="flex gap-4"><div className="w-1/3 min-w-0 space-y-2">
            {queues[filter].length === 0 && <p role="status" className="p-3 text-text-muted">{filter === 'all' ? '暂无整改工单' : `暂无${queueLabels[filter]}工单`}</p>}
            {queues[filter].map(x => <button type="button" aria-pressed={s.selectedId === x.id}
                className="block w-full text-left p-3 border border-border rounded focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent-primary"
                key={x.id} onClick={() => { setActor(''); setNote(''); void s.select(x.id); }}>
                <span className="block break-words">{x.title} · {labels[x.status]}{isOverdue(x.deadline, x.status) && ' · 已逾期'}</span>
                <span className="block mt-1 text-sm text-text-muted">截止日期：{x.deadline || '未设置'}</span>
                <span className="block text-sm text-text-muted break-words">负责人：{x.responsiblePerson}</span>
            </button>)}
        </div>{o && <div className="flex-1 space-y-3" key={o.id}><h3>{o.title} · {labels[o.status]}</h3>
        <button type="button" className="px-3 py-1 text-xs border border-border rounded text-accent-primary"
            onClick={() => useSafetyTrainingStore.getState().setPrefill({
                source: { kind: 'remediation', id: o.id }, topic: `${o.title}安全培训`,
            })}>发起安全培训</button>
        <p>{o.description}</p><p>负责人：{o.responsiblePerson} · 期限：{o.deadline}</p><p>方案：{o.plan}</p><h4>来源快照</h4><p>{o.sourceSnapshot.title}</p><p className="whitespace-pre-wrap">{o.sourceSnapshot.content}</p><h4>附件</h4>{o.evidence.map(e => <div key={e.id}><button onClick={() => void download(e.id)}>{e.fileName} ({e.byteSize}字节)</button> · {e.note}{['open', 'in_progress'].includes(o.status) && <button disabled={s.busy} onClick={() => void s.remove(e.id)}>移除</button>}</div>)}{['open', 'in_progress'].includes(o.status) && <label>添加证据（最多20MB）<input type="file" disabled={s.busy} onChange={async (e) => { const f = e.target.files?.[0]; if (f)
        await s.attach(f, note); e.target.value = ''; }}/></label>}{o.status !== 'closed' && <><label className="block">{o.status === 'pending_review' ? '复查人' : '操作人'}<input aria-label="操作人" value={actor} onChange={e => setActor(e.target.value)} className="block bg-bg-card border border-border"/></label><label className="block">完成／复查说明<textarea aria-label="操作说明" value={note} onChange={e => setNote(e.target.value)} className="block w-full bg-bg-card border border-border"/></label></>}{(o.status === 'open' ? ['start'] : o.status === 'in_progress' ? ['submit'] : o.status === 'pending_review' ? ['close', 'return'] : []).map((a: 'start' | 'submit' | 'close' | 'return') => <button className="mr-3" key={a} disabled={s.busy || !actor.trim() || (a !== 'start' && !note.trim()) || (a === 'submit' && !o.evidence.length)} onClick={async () => { if (await s.transition(a, actor, note))
        setNote(''); }}>{{ start: '开始整改', submit: '提交复查', close: '通过并关闭', return: '退回整改' }[a]}</button>)}<h4>操作历史</h4>{o.events.map(e => <p key={e.id}>{new Date(e.createdAt).toLocaleString()} · {e.actor} · {actionLabels[e.action] || e.action} · {e.note}</p>)}<p className="text-xs text-text-muted">关闭工单不会自动变更法规合规评价。</p></div>}</div></section>;
}

