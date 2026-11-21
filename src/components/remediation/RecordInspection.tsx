import React, { useState } from 'react';
import { useRemediationStore } from '../../store/remediationStore';
export default function RecordInspection({ id }: {
    id: number;
}) { const [open, setOpen] = useState(false), [inspector, setInspector] = useState(''), [note, setNote] = useState(''), [result, setResult] = useState<'passed' | 'issue'>('passed'); const s = useRemediationStore(); return <div><button onClick={() => setOpen(!open)}>记录执行</button>{open && <form onSubmit={async (e) => { e.preventDefault(); if (await s.record({ inspectionItemId: id, inspector, note, result })) {
    setOpen(false);
    setNote('');
} }}><input required aria-label="检查人" placeholder="检查人" value={inspector} onChange={e => setInspector(e.target.value)} className="bg-bg-dark"/><select aria-label="检查结果" value={result} onChange={e => setResult(e.target.value as 'passed' | 'issue')} className="bg-bg-dark"><option value="passed">通过</option><option value="issue">发现问题</option></select><textarea required={result === 'issue'} aria-label="检查发现" placeholder="检查发现" value={note} onChange={e => setNote(e.target.value)} className="bg-bg-dark"/>{s.error && <p role="alert">{s.error}</p>}<button disabled={s.busy}>保存执行记录</button></form>}</div>; }
