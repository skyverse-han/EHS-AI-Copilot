import React, { useRef, useState } from 'react';
import { useRemediationStore } from '../../store/remediationStore';
import { Presence } from '../ui/Presence';

export default function RecordInspection({ id }: { id: number }) {
    const [open, setOpen] = useState(false);
    const [inspector, setInspector] = useState('');
    const [note, setNote] = useState('');
    const [result, setResult] = useState<'passed' | 'issue'>('passed');
    const { record, busy, error } = useRemediationStore();
    const toggle = useRef<HTMLButtonElement>(null);
    return (
        <div>
            <button type="button" ref={toggle} aria-expanded={open} className="motion-control min-h-9 rounded px-2 text-accent-primary hover:bg-bg-hover" onClick={() => setOpen(!open)}>记录执行</button>
            <Presence show={open}>
                <form className="space-y-2 py-2" onSubmit={async event => {
                    event.preventDefault();
                    if (await record({ inspectionItemId: id, inspector, note, result })) {
                        toggle.current?.focus({ preventScroll: true });
                        setOpen(false);
                        setNote('');
                    }
                }}>
                    <div className="flex flex-wrap gap-2">
                        <input required aria-label="检查人" placeholder="检查人" value={inspector} onChange={event => setInspector(event.target.value)}
                            className="min-w-0 rounded border border-border bg-bg-dark px-2 py-1" />
                        <select aria-label="检查结果" value={result} onChange={event => setResult(event.target.value as 'passed' | 'issue')}
                            className="rounded border border-border bg-bg-dark px-2 py-1">
                            <option value="passed">通过</option>
                            <option value="issue">发现问题</option>
                        </select>
                    </div>
                    <textarea required={result === 'issue'} aria-label="检查发现" placeholder="检查发现" value={note} onChange={event => setNote(event.target.value)}
                        className="w-full rounded border border-border bg-bg-dark px-2 py-1" />
                    {error && <p role="alert" className="motion-feedback text-danger">{error}</p>}
                    {busy && <p role="status" className="motion-feedback text-text-secondary">正在保存执行记录…</p>}
                    <button className="motion-control min-h-9 rounded border border-border px-3 hover:bg-bg-hover disabled:opacity-50" disabled={busy}>保存执行记录</button>
                </form>
            </Presence>
        </div>
    );
}
