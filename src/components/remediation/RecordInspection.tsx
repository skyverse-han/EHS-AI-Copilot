import { translate } from '@/i18n/translate';
import React, { useRef, useState } from 'react';
import { useRemediationStore } from '../../store/remediationStore';
import { Presence } from '../ui/Presence';
import { toast } from '../ui/Toast';
import { useBusinessOperation } from '../ui/useBusinessOperation';

export default function RecordInspection({ id }: { id: number }) {
    const [open, setOpen] = useState(false);
    const [inspector, setInspector] = useState('');
    const [note, setNote] = useState('');
    const [result, setResult] = useState<'passed' | 'issue'>('passed');
    const { record, busy } = useRemediationStore();
    const operation = useBusinessOperation();
    const toggle = useRef<HTMLButtonElement>(null);
    return (
        <div>
            <button type="button" ref={toggle} aria-expanded={open} aria-busy={busy || operation.busy || undefined} disabled={busy || operation.busy} className="motion-control min-h-9 rounded px-2 text-accent-primary hover:bg-bg-hover disabled:opacity-50" onClick={() => {
                if (busy || operation.busy) return;
                operation.clearError();
                setOpen(!open);
            }}>{translate("记录执行")}</button>
            <Presence show={open}>
                <form className="space-y-2 py-2" onSubmit={event => {
                    event.preventDefault();
                    if (busy || operation.busy) return;
                    void operation.run(async isCurrent => {
                        const saved = await record({ inspectionItemId: id, inspector, note, result });
                        if (!isCurrent()) return;
                        if (!saved) throw new Error(useRemediationStore.getState().error || translate('未能保存检查执行记录，请重试'));
                        toast(translate('检查执行记录已保存'), 'success');
                        toggle.current?.focus({ preventScroll: true });
                        setOpen(false);
                        setNote('');
                    });
                }}>
                    <div className="flex flex-wrap gap-2">
                        <input required disabled={busy || operation.busy} aria-label={translate("检查人")} placeholder={translate("检查人")} value={inspector} onChange={event => setInspector(event.target.value)}
                            className="min-w-0 rounded border border-border bg-bg-dark px-2 py-1" />
                        <select disabled={busy || operation.busy} aria-label={translate("检查结果")} value={result} onChange={event => setResult(event.target.value as 'passed' | 'issue')}
                            className="rounded border border-border bg-bg-dark px-2 py-1">
                            <option value="passed">{translate("通过")}</option>
                            <option value="issue">{translate("发现问题")}</option>
                        </select>
                    </div>
                    <textarea required={result === 'issue'} disabled={busy || operation.busy} aria-label={translate("检查发现")} placeholder={translate("检查发现")} value={note} onChange={event => setNote(event.target.value)}
                        className="w-full rounded border border-border bg-bg-dark px-2 py-1" />
                    {operation.error && <p role="alert" className="motion-feedback text-danger">{operation.error}</p>}
                    {operation.busy && <p role="status" className="motion-feedback text-text-secondary">{translate("正在保存执行记录…")}</p>}
                    <button className="motion-control min-h-9 rounded border border-border px-3 hover:bg-bg-hover disabled:opacity-50" disabled={busy || operation.busy}>{translate("保存执行记录")}</button>
                </form>
            </Presence>
        </div>
    );
}
