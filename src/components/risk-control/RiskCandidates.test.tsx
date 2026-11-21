import React from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { IPCResult } from '../../contracts/electronApi';
import type { AdoptRiskCandidateResult, GenerateRiskCandidatesResult, RiskCandidate } from '../../contracts/riskCandidates';
import { applyCompanySession } from '../../renderer/api/companySession';
import { useDualPreventionStore as store } from '../../store/dualPreventionStore';
import RiskEvaluation from './RiskEvaluation';

const companyId = 'candidate-ui';
const activityRows = [
  { id: 1, name: '吊装', status: 'confirmed', activity_type: 'regular' },
  { id: 2, name: '检修', status: 'confirmed', activity_type: 'unusual' },
  { id: 3, name: '巡检', status: 'draft', activity_type: 'regular' },
];
const candidate: RiskCandidate = {
  id: 'candidate-1',
  activityId: 1,
  hazardSource: '吊物坠落',
  hazardCategory: 'energy',
  accidentType: '物体打击',
  verification: '查看吊具和禁入区域',
  citations: [{ articleId: 'article-1', regulationName: '测试法规', articleNumber: '第一条', excerpt: '检查起重吊具。' }],
};
const risk = {
  id: 5, activity_id: 1, company_id: companyId, hazard_source: '已采纳吊物坠落', hazard_category: 'energy',
  accident_type: '物体打击', eval_method: 'lec', lec_l: 1, lec_e: 2, lec_c: 10, lec_d: 20, risk_level: 'blue',
};
const adopted = { riskId: risk.id, activityId: 1, lecD: 20, riskLevel: 'blue' } as const;
let revision = 0;
let originalAPI: Window['electronAPI'];

function deferred<T>() {
  let resolve: (value: T) => void;
  const promise = new Promise<T>(complete => { resolve = complete; });
  return { promise, resolve };
}

function setupApi() {
  const generateRiskCandidates = vi.fn()
    .mockResolvedValue({ success: true, data: { activityId: 1, items: [candidate, {
      ...candidate, id: 'candidate-2', hazardSource: '无引用候选', verification: '检查现场警戒线', citations: [],
    }] } });
  const adoptRiskCandidate = vi.fn().mockResolvedValue({ success: true, data: adopted });
  const dpGetRiskItems = vi.fn().mockResolvedValue({ success: true, data: [] });
  const dpSaveRiskItems = vi.fn();
  window.electronAPI = {
    previewRegulationScope: vi.fn(async (asOf: string) => ({ success: true, data: { asOf, revision: 'scope-r1', entries: [{ fileId: 'file-1', title: '范围测试法规', disposition: 'recommended', explanation: '有效' }] } })),
    dpGetActivities: async () => ({ success: true, data: activityRows }),
    generateRiskCandidates, adoptRiskCandidate, dpGetRiskItems, dpSaveRiskItems,
  } as unknown as Window['electronAPI'];
  return { generateRiskCandidates, adoptRiskCandidate, dpGetRiskItems, dpSaveRiskItems };
}

async function renderEvaluation() {
  const view = render(<RiskEvaluation onNext={vi.fn()} onPrev={vi.fn()} />);
  await screen.findByRole('option', { name: /^吊装/ });
  return view;
}

function setCompanyProfile(id: string) {
  store.setState({
    companyProfile: {
      id, name: '测试企业', industry: '', scale: '', processDesc: '',
      specialEquipment: [], chemicals: [], riskTags: [],
    },
  });
}

function selectActivity(value: string) {
  fireEvent.change(screen.getByRole('combobox'), { target: { value } });
}

async function clickGenerate() {
  fireEvent.click(screen.getByRole('button', { name: '生成危险源候选' }));
  const confirm = await screen.findByRole('button', { name: '确认范围并继续' });
  fireEvent.click(confirm);
}

function candidateForm() {
  const form = screen.getByRole('heading', { name: candidate.hazardSource }).closest('form');
  const ui = within(form!);
  return {
    l: ui.getByRole('spinbutton', { name: /^L/ }),
    e: ui.getByRole('spinbutton', { name: /^E/ }),
    c: ui.getByRole('spinbutton', { name: /^C/ }),
    adopt: ui.getByRole('button', { name: '确认核实并采纳' }),
  };
}

beforeEach(async () => {
  originalAPI = window.electronAPI;
  await applyCompanySession({ companyId, revision: ++revision });
  setCompanyProfile(companyId);
});

afterEach(() => {
  cleanup();
  store.getState().reset();
  window.electronAPI = originalAPI;
});

it('确认活动后由用户显式生成和采纳，失败保留三参数，成功重读活动风险', async () => {
  const api = setupApi();
  await renderEvaluation();
  expect(screen.queryByRole('button', { name: '生成危险源候选' })).toBeNull();
  selectActivity('3');
  expect(screen.getByText('请先在作业活动列表确认此活动，再生成危险源候选。')).toBeVisible();
  selectActivity('1');
  expect(api.generateRiskCandidates).not.toHaveBeenCalled();
  expect(screen.getByText(/本活动的名称、类型和当前企业法规库/)).toBeVisible();
  await clickGenerate();

  expect(await screen.findByText('检查起重吊具。')).toBeVisible();
  expect(screen.getByText('现场核实点：查看吊具和禁入区域')).toBeVisible();
  expect(screen.getByText(/无法规引用/)).toBeVisible();
  expect(api.generateRiskCandidates).toHaveBeenCalledExactlyOnceWith(1, expect.objectContaining({ fileIds: ['file-1'], revision: 'scope-r1' }));
  expect(api.adoptRiskCandidate).not.toHaveBeenCalled();
  expect(api.dpSaveRiskItems).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: '确认并进入下一步' })).toBeDisabled();

  fireEvent.click(screen.getAllByRole('button', { name: '忽略' })[1]);
  expect(screen.queryByText('无引用候选')).toBeNull();
  const { l, e, c, adopt } = candidateForm();
  expect(l).toHaveValue(null);
  expect(e).toHaveValue(null);
  expect(c).toHaveValue(null);
  expect(adopt).toBeDisabled();
  fireEvent.change(l, { target: { value: '1' } });
  fireEvent.change(e, { target: { value: '2' } });
  expect(adopt).toBeDisabled();
  fireEvent.change(c, { target: { value: '101' } });
  expect(adopt).toBeDisabled();
  fireEvent.change(c, { target: { value: '10' } });
  expect(adopt).toBeEnabled();

  const failure = deferred<IPCResult<AdoptRiskCandidateResult>>();
  api.adoptRiskCandidate.mockReturnValueOnce(failure.promise);
  api.dpGetRiskItems.mockClear();
  fireEvent.click(adopt);
  fireEvent.click(adopt);
  expect(api.adoptRiskCandidate).toHaveBeenCalledExactlyOnceWith({ candidateId: candidate.id, l: 1, e: 2, c: 10 });
  await act(async () => failure.resolve({ success: false, error: '暂时无法保存' }));
  expect(screen.getByRole('alert')).toHaveTextContent('暂时无法保存');
  expect(api.dpGetRiskItems).not.toHaveBeenCalled();
  expect(l).toHaveValue(1);
  expect(e).toHaveValue(2);
  expect(c).toHaveValue(10);

  api.dpGetRiskItems.mockResolvedValueOnce({ success: true, data: [risk] });
  fireEvent.click(adopt);
  expect(await screen.findByRole('heading', { name: risk.hazard_source })).toBeVisible();
  expect(api.dpGetRiskItems).toHaveBeenCalledExactlyOnceWith(1);
  expect(screen.queryByRole('heading', { name: candidate.hazardSource })).toBeNull();
  expect(screen.getByRole('button', { name: '确认并进入下一步' })).toBeEnabled();
});

it.each(['活动切换', '跨公司', '同公司恢复', '卸载'] as const)('%s 后忽略旧生成结果', async mode => {
  const api = setupApi();
  const oldResponse = deferred<IPCResult<GenerateRiskCandidatesResult>>();
  api.generateRiskCandidates.mockReturnValueOnce(oldResponse.promise);
  const view = await renderEvaluation();
  selectActivity('1');
  await clickGenerate();
  fireEvent.click(screen.getByRole('button', { name: '生成中…' }));
  expect(api.generateRiskCandidates).toHaveBeenCalledExactlyOnceWith(1, expect.objectContaining({ fileIds: ['file-1'], revision: 'scope-r1' }));

  if (mode === '活动切换') selectActivity('2');
  else if (mode === '卸载') view.unmount();
  else {
    const nextCompany = mode === '跨公司' ? 'other-company' : companyId;
    await act(async () => {
      await applyCompanySession({ companyId: nextCompany, revision: ++revision });
      setCompanyProfile(nextCompany);
      await store.getState().loadActivities();
    });
    expect(screen.getByRole('combobox')).toHaveValue('');
    selectActivity('1');
  }
  await act(async () => oldResponse.resolve({ success: true, data: { activityId: 1, items: [candidate] } }));
  expect(screen.queryByRole('heading', { name: candidate.hazardSource })).toBeNull();
  expect(api.adoptRiskCandidate).not.toHaveBeenCalled();
});

it('切换活动后拒绝旧采纳触发刷新，并丢弃迟到的旧活动风险列表', async () => {
  const api = setupApi();
  const oldAdoption = deferred<IPCResult<AdoptRiskCandidateResult>>();
  const oldRisks = deferred<IPCResult<unknown>>();
  api.adoptRiskCandidate.mockReturnValueOnce(oldAdoption.promise);
  api.dpGetRiskItems.mockReturnValueOnce(oldRisks.promise);
  await renderEvaluation();
  selectActivity('1');
  await clickGenerate();
  await screen.findByRole('heading', { name: candidate.hazardSource });
  const { l, e, c, adopt } = candidateForm();
  fireEvent.change(l, { target: { value: '1' } });
  fireEvent.change(e, { target: { value: '2' } });
  fireEvent.change(c, { target: { value: '10' } });
  fireEvent.click(adopt);

  selectActivity('2');
  await act(async () => {
    oldAdoption.resolve({ success: true, data: adopted });
    oldRisks.resolve({ success: true, data: [risk] });
  });
  expect(api.dpGetRiskItems.mock.calls).toEqual([[1], [2]]);
  expect(store.getState().riskItems).toEqual([]);
  expect(screen.queryByText(/已采纳/)).toBeNull();
});
