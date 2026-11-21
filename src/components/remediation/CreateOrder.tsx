import React, { useState, useEffect, useRef } from 'react';
import { useRemediationStore } from '../../store/remediationStore';
import type { CreateRemediationInput } from '../../contracts/remediation';
export default function CreateOrder({ sourceKind, sourceId, onClose }: {
    sourceKind: CreateRemediationInput['sourceKind'];
    sourceId: string;
    onClose: () => void;
}) {
    const mounted = useRef(true);
    useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
    const [form, setForm] = useState({ title: '', description: '', responsiblePerson: '', deadline: '', plan: '', actor: '' });
    const [requestId] = useState(() => crypto.randomUUID());
    const { create, busy, error } = useRemediationStore();
    return <form role="dialog" aria-label="创建整改工单" className="fixed z-50 inset-8 overflow-auto p-6 space-y-3 bg-bg-dark border border-border rounded-lg shadow-xl" onSubmit={async (e) => { e.preventDefault(); if (await create({ ...form, requestId, sourceKind, sourceId }) && mounted.current)
        onClose(); }}><h3>创建整改工单</h3>{Object.entries({ title: '工单标题', description: '问题描述', responsiblePerson: '负责人', deadline: '期限', plan: '整改方案', actor: '记录人' }).map(([key, label]) => <label className="block" key={key}>{label}<input required aria-label={label} className="block w-full bg-bg-card border border-border p-2" type={key === 'deadline' ? 'date' : 'text'} value={form[key]} onChange={e => setForm({ ...form, [key]: e.target.value })}/></label>)}{error && <p role="alert">{error}</p>}<button disabled={busy}>创建工单</button> <button type="button" onClick={onClose}>取消</button></form>;
}
