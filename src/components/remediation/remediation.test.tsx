import React from 'react';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { afterEach, it, expect, vi } from 'vitest';
import CreateOrder from './CreateOrder';
import RecordInspection from './RecordInspection';
import { useRemediationStore } from '../../store/remediationStore';
import { applyCompanySession } from '../../renderer/api/companySession';
afterEach(cleanup);
it('真实工单表单保留被拒绝输入，修正后仅成功关闭', async () => { await applyCompanySession({ companyId: 'UI', revision: 1000 }); const create = vi.fn().mockResolvedValueOnce({ success: false, error: '期限无效' }).mockResolvedValueOnce({ success: true, data: { id: 'o' } }); window.electronAPI = { createRemediation: create } as any; const close = vi.fn(); render(<CreateOrder sourceKind="article" sourceId="a" onClose={close}/>); for (const [label, value] of Object.entries({ '工单标题': '修复', '问题描述': '缺失护栏', '负责人': '李四', '期限': '2026-11-12', '整改方案': '安装护栏', '记录人': '张三' })) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
} fireEvent.submit(screen.getByRole('dialog')); await screen.findByRole('alert'); expect(close).not.toHaveBeenCalled(); expect(screen.getByLabelText('问题描述')).toHaveValue('缺失护栏'); fireEvent.submit(screen.getByRole('dialog')); await waitFor(() => expect(close).toHaveBeenCalledOnce()); expect(create.mock.calls[0][0].requestId).toBe(create.mock.calls[1][0].requestId); });
it('检查执行发现问题时传递模板ID并保留失败发现', async () => { const record = vi.fn().mockResolvedValue({ success: false, error: '保存失败' }); window.electronAPI = { recordInspection: record } as any; useRemediationStore.setState({ busy: false, error: null }); render(<RecordInspection id={7}/>); fireEvent.click(screen.getByText('记录执行')); fireEvent.change(screen.getByLabelText('检查人'), { target: { value: '张三' } }); fireEvent.change(screen.getByLabelText('检查结果'), { target: { value: 'issue' } }); fireEvent.change(screen.getByLabelText('检查发现'), { target: { value: '设备泄漏' } }); fireEvent.click(screen.getByText('保存执行记录')); await screen.findByText('保存失败'); expect(record).toHaveBeenCalledWith({ inspectionItemId: 7, inspector: '张三', result: 'issue', note: '设备泄漏' }); expect(screen.getByLabelText('检查发现')).toHaveValue('设备泄漏'); });
