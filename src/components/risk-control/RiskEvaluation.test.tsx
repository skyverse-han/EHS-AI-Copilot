import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { applyCompanySession } from '../../renderer/api/companySession';
import { useDualPreventionStore as store } from '../../store/dualPreventionStore';
import RiskEvaluation from './RiskEvaluation';

const companyId = 'risk-test';
const activityId = 10;
const originalBasis = '《安全生产法》第四十二条';
const risk = {
  id: 1,
  activityId,
  companyId,
  hazardSource: '吊装作业',
  hazardCategory: 'energy',
  accidentType: '物体打击',
  evalMethod: 'matrix',
  riskLevel: 'yellow',
  aiAdjusted: false,
} as const;

let revision = 0;
let originalAPI: Window['electronAPI'];

beforeEach(async () => {
  originalAPI = window.electronAPI;
  await applyCompanySession({ companyId, revision: ++revision });
  store.setState({
    companyProfile: {
      id: companyId, name: '测试企业', industry: '', scale: '', processDesc: '',
      specialEquipment: [], chemicals: [], riskTags: [],
    },
  });
});

afterEach(() => {
  cleanup();
  store.getState().reset();
  window.electronAPI = originalAPI;
});

it('真实风险评价页显示文本及数组依据，且调级时保留历史 TEXT', async () => {
  const legalBasisValues = [
    originalBasis, '["依据一","依据二"]', null, '', '  ', '[]', ['数组依据'],
  ];
  const getRiskItems = vi.fn(async () => ({
    success: true,
    data: legalBasisValues.map((legal_basis, index) => ({
      id: index + 1,
      activity_id: activityId,
      company_id: companyId,
      hazard_source: `吊装风险 ${index + 1}`,
      hazard_category: 'energy',
      accident_type: '物体打击',
      eval_method: index === 0 ? 'lec' : 'matrix',
      lec_l: index === 0 ? 1 : null,
      lec_e: index === 0 ? 2 : null,
      lec_c: index === 0 ? 10 : null,
      lec_d: index === 0 ? 20 : null,
      risk_level: 'yellow',
      legal_basis,
      ai_adjusted: 0,
    })),
  }));
  const updateRiskItem = vi.fn(async () => ({ success: true }));
  window.electronAPI = {
    dpGetActivities: async () => ({ success: true, data: [{ id: activityId, name: '吊装' }] }),
    dpGetRiskItems: getRiskItems,
    dpUpdateRiskItem: updateRiskItem,
  } as unknown as Window['electronAPI'];

  render(<RiskEvaluation onNext={() => {}} onPrev={() => {}} />);
  await screen.findByRole('option', { name: /^吊装/ });
  fireEvent.change(screen.getByRole('combobox'), { target: { value: String(activityId) } });

  expect(await screen.findByText(originalBasis)).toBeVisible();
  for (const basis of ['依据一', '依据二', '数组依据']) {
    expect(screen.getByText(basis)).toBeVisible();
  }
  expect(screen.getAllByText('法规依据')).toHaveLength(3);
  expect(screen.getAllByRole('heading', { name: /^吊装风险/ })).toHaveLength(7);

  fireEvent.click(screen.getAllByRole('button', { name: '调整' })[0]);
  await act(async () => {
    fireEvent.change(screen.getAllByRole('spinbutton')[0], { target: { value: '2' } });
  });
  expect(updateRiskItem).toHaveBeenNthCalledWith(1, 1, {
    lecL: 2,
    lecD: 40,
    riskLevel: 'yellow',
    aiAdjusted: 1,
    adjustReason: '人工调整LEC参数',
  });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '红色' })); });
  expect(updateRiskItem).toHaveBeenNthCalledWith(2, 1, {
    riskLevel: 'red',
    aiAdjusted: 1,
    adjustReason: '人工调整风险等级',
  });
  expect(store.getState().riskItems[0]).toMatchObject({
    riskLevel: 'red', legalBasis: [originalBasis], aiAdjusted: true,
  });
});

it('批量保存使用 SQLite TEXT 及数字标志，回包恢复为界面数据', async () => {
  const saveRiskItems = vi.fn(async rows => ({
    success: true,
    data: rows.map((row, index) => ({ ...row, id: index + 1 })),
  }));
  window.electronAPI = { dpSaveRiskItems: saveRiskItems } as unknown as Window['electronAPI'];

  await store.getState().saveRiskItems([
    { ...risk, legalBasis: ['依据一', '依据二'] },
    { ...risk, legalBasis: originalBasis },
    { ...risk, legalBasis: [] },
    { ...risk },
  ]);

  const [json, text, empty, omitted] = saveRiskItems.mock.calls[0][0];
  expect(json).toMatchObject({ legalBasis: '["依据一","依据二"]', aiAdjusted: 0 });
  expect(text.legalBasis).toBe(originalBasis);
  expect(empty.legalBasis).toBe('[]');
  expect(omitted).not.toHaveProperty('legalBasis');
  expect(store.getState().riskItems.map(row => row.legalBasis)).toEqual([
    ['依据一', '依据二'], [originalBasis], [], [],
  ]);
});

it('局部更新序列化法规依据，保存失败或无效回包时保留原数据', async () => {
  const updateRiskItem = vi.fn()
    .mockResolvedValueOnce({ success: false, error: '磁盘不可写' })
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce({ success: true });
  window.electronAPI = { dpUpdateRiskItem: updateRiskItem } as unknown as Window['electronAPI'];
  const originalRisk = { ...risk, legalBasis: [originalBasis] };
  store.setState({ riskItems: [originalRisk] });

  const updates = { legalBasis: ['新依据'] };
  await store.getState().updateRiskItem(1, updates);
  expect(store.getState().error).toBe('磁盘不可写');
  expect(store.getState().riskItems).toEqual([originalRisk]);
  await store.getState().updateRiskItem(1, updates);
  expect(store.getState().error).toBe('IPC 返回了无效结果');
  expect(store.getState().riskItems).toEqual([originalRisk]);
  await store.getState().updateRiskItem(1, updates);
  expect(updateRiskItem).toHaveBeenLastCalledWith(1, { legalBasis: '["新依据"]' });
  expect(store.getState().error).toBeNull();
  expect(store.getState().riskItems).toEqual([{ ...risk, ...updates }]);
});
