import { translate } from '@/i18n/translate';
import React, { useLayoutEffect, useRef, useState } from 'react';
import { useRemediationStore } from '../../store/remediationStore';
import type { CreateRemediationInput } from '../../contracts/remediation';
import { captureCompanySession, isCompanySessionCurrent } from '../../renderer/api/companySession';
import { toast } from '../ui/Toast';

const fields = {
    title: '工单标题',
    description: '问题描述',
    responsiblePerson: '负责人',
    deadline: '期限',
    plan: '整改方案',
    actor: '记录人',
} as const;

export default function CreateOrder({ sourceKind, sourceId, onClose }: {
    sourceKind: CreateRemediationInput['sourceKind'];
    sourceId: string;
    onClose: () => void;
}) {
    const formRef = useRef<HTMLFormElement>(null);
    const mounted = useRef(false);
    const close = useRef(onClose);
    const [closing, setClosing] = useState(false);
    const [form, setForm] = useState({ title: '', description: '', responsiblePerson: '', deadline: '', plan: '', actor: '' });
    const [requestId] = useState(() => crypto.randomUUID());
    const { create, busy, error } = useRemediationStore();

    useLayoutEffect(() => { close.current = onClose; }, [onClose]);
    useLayoutEffect(() => {
        mounted.current = true;
        const previous = document.activeElement;
        const element = formRef.current;
        element?.querySelector('input')?.focus({ preventScroll: true });
        return () => {
            mounted.current = false;
            if ((element?.contains(document.activeElement) || document.activeElement === document.body)
                && previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
        };
    }, []);
    useLayoutEffect(() => {
        if (!closing) return;
        const animations = formRef.current?.getAnimations?.() || [];
        if (!animations.length) {
            close.current();
            return;
        }
        void Promise.allSettled(animations.map(animation => animation.finished)).then(() => {
            if (mounted.current) close.current();
        });
    }, [closing]);

    return (
        <form
            ref={formRef}
            role="dialog"
            aria-label={translate("创建整改工单")}
            aria-busy={busy || undefined}
            aria-hidden={closing || undefined}
            data-presence={closing ? 'exiting' : 'visible'}
            {...(closing ? { inert: '' } : undefined)}
            className="fixed z-50 inset-3 sm:inset-8 mx-auto max-w-3xl overflow-y-auto p-4 sm:p-6 space-y-3 bg-bg-dark border border-border rounded-lg shadow-xl"
            onKeyDown={event => {
                if (event.key !== 'Escape') return;
                event.preventDefault();
                event.stopPropagation();
                if (!useRemediationStore.getState().busy) setClosing(true);
            }}
            onSubmit={async event => {
                event.preventDefault();
                if (closing || useRemediationStore.getState().busy) return;
                const session = captureCompanySession();
                if (await create({ ...form, requestId, sourceKind, sourceId }) && mounted.current && isCompanySessionCurrent(session)) {
                    toast(translate('整改工单已创建'), 'success');
                    setClosing(true);
                }
            }}
        >
            <h3 className="font-semibold text-text-heading">{translate("创建整改工单")}</h3>
            {(Object.keys(fields) as Array<keyof typeof fields>).map(key => (
                <label className="block" key={key}>{fields[key]}
                    <input
                        required
                        disabled={busy}
                        aria-label={fields[key]}
                        className="block w-full bg-bg-card border border-border rounded p-2"
                        type={key === 'deadline' ? 'date' : 'text'}
                        value={form[key]}
                        onChange={event => setForm({ ...form, [key]: event.target.value })}
                    />
                </label>
            ))}
            {busy && <p role="status" className="motion-feedback text-text-secondary">{translate("正在创建工单…")}</p>}
            {error && <p role="alert" className="motion-feedback text-danger">{error}</p>}
            <div className="flex flex-wrap gap-2">
                <button className="motion-control min-h-10 rounded bg-accent-primary px-4 text-white enabled:hover:bg-accent-primary/90 disabled:opacity-50" disabled={busy}>{translate("创建工单")}</button>
                <button className="motion-control min-h-10 rounded border border-border px-4 enabled:hover:bg-bg-hover disabled:opacity-50" disabled={busy} type="button" onClick={() => setClosing(true)}>{translate("取消")}</button>
            </div>
        </form>
    );
}
