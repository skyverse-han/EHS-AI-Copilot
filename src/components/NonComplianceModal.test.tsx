import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { useLocaleStore } from '../store/localeStore';
import NonComplianceModal from './NonComplianceModal';

afterEach(() => {
  cleanup();
  useLocaleStore.getState().setLanguage('zh-CN');
});

function planPlaceholder(): string {
  const box = screen.getAllByRole('textbox').find(element => element.tagName === 'TEXTAREA' && element.getAttribute('rows') === '3' && element.id !== 'non-compliance-description');
  if (!(box instanceof HTMLTextAreaElement)) throw new Error('找不到整改措施输入框');
  return box.placeholder;
}

it('整改措施的示例按行显示，不把换行显示成反斜杠', () => {
  render(<NonComplianceModal articleId="article-a" isOpen onClose={() => {}} onSubmit={() => {}} />);
  expect(planPlaceholder()).toBe('1. 措施一\n2. 措施二\n3. 措施三');
});

it('英文示例同样按行显示', () => {
  useLocaleStore.getState().setLanguage('en');
  render(<NonComplianceModal articleId="article-a" isOpen onClose={() => {}} onSubmit={() => {}} />);
  expect(planPlaceholder()).toBe('1. Measure one\n2. Measure two\n3. Measure three');
});
