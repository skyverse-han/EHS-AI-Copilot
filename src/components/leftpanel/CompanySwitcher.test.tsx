import { useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { CompanyInfo } from '@/store/companyStore';
import CompanySwitcher from './CompanySwitcher';

const active: CompanyInfo = {
  id: 'a', name: '甲企业', industry: '', contactPerson: '', contactEmail: '',
  dataPath: '/data/a', createdAt: 1,
};
const other = { ...active, id: 'b', name: '乙企业', dataPath: '/data/b' };

it('触发器与菜单中的 Escape 只关闭企业菜单并归还焦点', () => {
  const parentEscape = vi.fn();
  function Panel() {
    const [open, setOpen] = useState(false);
    return (
      <div onKeyDown={event => { if (event.key === 'Escape') parentEscape(); }}>
        <CompanySwitcher activeCompany={active} companies={[active, other]} showMenu={open}
          onToggleMenu={() => setOpen(value => !value)}
          onSwitch={vi.fn()} onDeleteCompany={vi.fn()} onAddCompany={vi.fn()} />
      </div>
    );
  }
  render(<Panel />);
  const trigger = screen.getByRole('button', { name: active.name });
  trigger.focus();
  fireEvent.click(trigger);
  fireEvent.keyDown(trigger, { key: 'Escape' });
  expect(trigger).toHaveAttribute('aria-expanded', 'false');
  expect(trigger).toHaveFocus();
  expect(parentEscape).not.toHaveBeenCalled();

  fireEvent.click(trigger);
  const menuButton = screen.getByRole('button', { name: '删除 乙企业' });
  menuButton.focus();
  fireEvent.keyDown(menuButton, { key: 'Escape' });
  expect(menuButton).not.toBeInTheDocument();
  expect(trigger).toHaveFocus();
  expect(parentEscape).not.toHaveBeenCalled();

  fireEvent.keyDown(trigger, { key: 'Escape' });
  expect(parentEscape).toHaveBeenCalledOnce();
});

it('切换失败保留企业菜单并显示原因，修复问题后可重试', async () => {
  const onSwitch = vi.fn()
    .mockRejectedValueOnce(new Error('目标企业数据库无法打开'))
    .mockResolvedValue(undefined);
  function Panel() {
    const [open, setOpen] = useState(false);
    return <CompanySwitcher activeCompany={active} companies={[active, other]} showMenu={open}
      onToggleMenu={() => setOpen(value => !value)} onSwitch={onSwitch}
      onDeleteCompany={vi.fn()} onAddCompany={vi.fn()} />;
  }

  render(<Panel />);
  const trigger = screen.getByRole('button', { name: active.name });
  fireEvent.click(trigger);
  const target = screen.getByRole('button', { name: other.name });
  fireEvent.click(target);
  expect(await screen.findByRole('alert')).toHaveTextContent('目标企业数据库无法打开');
  expect(trigger).toHaveAttribute('aria-expanded', 'true');
  expect(screen.getByRole('button', { name: other.name })).toBeEnabled();

  fireEvent.click(screen.getByRole('button', { name: other.name }));
  await waitFor(() => expect(trigger).toHaveAttribute('aria-expanded', 'false'));
  expect(onSwitch).toHaveBeenCalledTimes(2);
});
