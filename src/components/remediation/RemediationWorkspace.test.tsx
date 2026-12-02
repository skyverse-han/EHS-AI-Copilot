import React from 'react';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import RemediationWorkspace, { buildRemediationQueues, isOverdue } from './RemediationWorkspace';
import { useRemediationStore } from '../../store/remediationStore';
import { applyCompanySession, getCurrentCompanySession } from '../../renderer/api/companySession';
import type { RemediationOrder } from '../../contracts/remediation';

const order = (id: string, deadline: string, status: RemediationOrder['status'] = 'open') => ({
    id, deadline, status, title: id, description: '问题', responsiblePerson: '负责人', plan: '方案',
    sourceSnapshot: { title: '来源', content: '内容' }, events: [], evidence: [], revision: 1,
} as RemediationOrder);
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers(); });

it('用本地日历日期跨月筛选，排除关闭项并稳定排序，不改变全部顺序', () => {
    const orders = [order('七天', '2026-11-05'), order('逾期后', '2026-10-28'),
        order('今天甲', '2026-10-29', 'pending_review'), order('八天', '2026-11-06'),
        order('今天乙', '2026-10-29'), order('逾期前', '2026-10-01', 'pending_review'),
        order('关闭逾期', '2026-10-01', 'closed'), order('关闭将到期', '2026-11-01', 'closed')];
    const queues = buildRemediationQueues(orders, new Date(2026, 9, 29, 23, 59));
    expect(queues.all).toBe(orders);
    expect(queues.upcoming.map(x => x.id)).toEqual(['今天甲', '今天乙', '七天']);
    expect(queues.overdue.map(x => x.id)).toEqual(['逾期前', '逾期后']);
    expect(queues.review.map(x => x.id)).toEqual(['今天甲', '逾期前']);
    expect(isOverdue('2026-10-29', 'open', new Date(2026, 9, 29))).toBe(false);
    expect(buildRemediationQueues([order('跨年', '2027-01-04')], new Date(2026, 11, 28)).upcoming).toHaveLength(1);
});

it.each([['切换企业', 'other-company'], ['恢复同一企业', 'remediation-company']])('%s重置筛选并重新加载，关闭工单时保留当前详情', async (_, nextCompanyId) => {
    vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 10, 19, 23, 30));
    const revision = getCurrentCompanySession().revision + 1;
    await applyCompanySession({ companyId: 'remediation-company', revision });
    const current = order('需要复查', '2026-11-19', 'pending_review');
    const originalLoad = useRemediationStore.getState().load;
    const originalSelect = useRemediationStore.getState().select;
    const originalTransition = useRemediationStore.getState().transition;
    const load = vi.fn().mockResolvedValue(true);
    const select = vi.fn(async () => { useRemediationStore.setState({ selectedId: current.id, selected: current }); return true; });
    const transition = vi.fn(async () => {
        const closed = { ...current, status: 'closed' as const };
        useRemediationStore.setState({ orders: [closed], selected: closed }); return true;
    });
    useRemediationStore.setState({ orders: [current], executions: [], selected: null, selectedId: null, busy: false, error: null, load, select, transition });
    try {
        render(<RemediationWorkspace />);
        fireEvent.click(screen.getByRole('button', { name: /^待复查（1）/ }));
        fireEvent.click(screen.getByRole('button', { name: /需要复查 · 待复查/ }));
        expect(select).toHaveBeenCalledWith(current.id);
        expect(screen.getByText('截止日期：2026-11-19')).toBeInTheDocument();
        fireEvent.change(screen.getByLabelText('操作人'), { target: { value: '复查人' } });
        fireEvent.change(screen.getByLabelText('操作说明'), { target: { value: '整改完成' } });
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: '通过并关闭' })); });
        expect(screen.getByRole('heading', { name: '需要复查 · 已关闭' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /^待复查（0）/ })).toHaveAttribute('aria-pressed', 'true');
        expect(screen.getByRole('button', { name: /^即将到期（0）/ })).toBeInTheDocument();
        expect(screen.getByText('暂无待复查工单')).toBeInTheDocument();
        await act(async () => { await applyCompanySession({ companyId: nextCompanyId, revision: revision + 1 }); });
        expect(screen.getByRole('button', { name: /^全部/ })).toHaveAttribute('aria-pressed', 'true');
        expect(screen.queryByRole('heading', { name: '需要复查 · 已关闭' })).not.toBeInTheDocument();
        expect(screen.getByText('暂无整改工单')).toBeInTheDocument();
        expect(load).toHaveBeenCalledTimes(2);
    } finally {
        cleanup();
        useRemediationStore.setState({ orders: [], selected: null, selectedId: null, load: originalLoad, select: originalSelect, transition: originalTransition });
    }
});
