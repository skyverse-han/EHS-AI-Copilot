import type { ComponentProps } from 'react';
import { render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { RegulationFile } from '@/types';
import RegulationList from './RegulationList';

const virtualMock = vi.hoisted(() => ({
  options: null as null | {
    count: number;
    overscan?: number;
    estimateSize: (index: number) => number;
    getItemKey: (index: number) => string | number;
    getScrollElement: () => Element | null;
  },
}));

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: (options: NonNullable<typeof virtualMock.options>) => {
    virtualMock.options = options;
    return {
      getVirtualItems: () => [
        { index: 0, start: 0 },
        { index: 2, start: 192 },
      ],
      getTotalSize: () => options.count * 96,
      measureElement: () => {},
      measure: () => {},
    };
  },
}));

function file(id: string, name: string): RegulationFile {
  return {
    id, fileName: `${name}.pdf`, fileType: 'pdf', uploadTime: 0, vaultFilePath: `${name}.md`,
    regulationName: name, publishOrg: '', publishDate: '', effectiveDate: '', articleCount: 1,
    categoryId: null, categoryName: null, categoryConfidence: null, categoryManuallySet: false,
    complianceRate: 0, compliantCount: 0, nonCompliantCount: 0, notApplicableCount: 0,
    unjudgedCount: 0, autoJudgedCount: 0, manualJudgedCount: 0,
  };
}

function filesNamed(count: number) {
  return Array.from({ length: count }, (_, index) => file(`f${index}`, `法规${index}`));
}

function renderList(files: RegulationFile[], overrides: Partial<ComponentProps<typeof RegulationList>> = {}) {
  return render(
    <div data-testid="scroller">
      <RegulationList
        files={files}
        currentFile={null}
        selectedFileIds={new Set()}
        isTabOpen={() => null}
        isLoading={false}
        onFileClick={vi.fn()}
        onContextMenu={vi.fn()}
        onToggleSelect={vi.fn()}
        onToggleSelectAll={vi.fn()}
        onBatchDelete={vi.fn()}
        onBatchReport={vi.fn()}
        {...overrides}
      />
    </div>,
  );
}

beforeEach(() => {
  virtualMock.options = null;
});

it('文件少于 40 个时渲染全部卡片', () => {
  const files = filesNamed(3);
  renderList(files, { currentFile: files[1] });

  expect(screen.getAllByRole('article')).toHaveLength(3);
  expect(screen.getByRole('article', { name: '法规0，1 条款' })).toBeInTheDocument();
  expect(screen.getByRole('article', { name: '法规1，1 条款' })).toBeInTheDocument();
  expect(screen.getByRole('article', { name: '法规2，1 条款' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '法规1' })).toHaveAttribute('aria-current', 'true');
  expect(screen.getByRole('checkbox', { name: '全选' })).not.toBeChecked();
});

it('没有法规文件时显示空状态', () => {
  renderList([]);

  expect(screen.getByText('暂无法规文件')).toBeInTheDocument();
  expect(screen.queryByRole('article')).not.toBeInTheDocument();
  expect(virtualMock.options?.count).toBe(0);
});

it('加载中显示加载文案且不显示卡片', () => {
  renderList(filesNamed(3), { isLoading: true });

  expect(screen.getByText('加载法规文件...')).toBeInTheDocument();
  expect(screen.queryByRole('article')).not.toBeInTheDocument();
  expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  expect(virtualMock.options?.count).toBe(3);
});

it('不少于 40 个文件时只渲染虚拟行，全选仍按全部文件计算', () => {
  const files = filesNamed(40);
  const { rerender } = renderList(files, {
    currentFile: files[2],
    selectedFileIds: new Set(['f0', 'f2']),
  });

  expect(screen.getAllByRole('article')).toHaveLength(2);
  expect(screen.getByRole('article', { name: '法规0，1 条款' })).toBeInTheDocument();
  expect(screen.getByRole('article', { name: '法规2，1 条款' })).toBeInTheDocument();
  expect(screen.queryByRole('article', { name: '法规1，1 条款' })).not.toBeInTheDocument();
  expect(screen.getByRole('checkbox', { name: '选择 法规0' })).toBeChecked();
  expect(screen.getByRole('checkbox', { name: '选择 法规2' })).toBeChecked();
  expect(screen.getByRole('button', { name: '法规2' })).toHaveAttribute('aria-current', 'true');

  const selectAll = screen.getByRole('checkbox', { name: /已选\s*2\s*项/ });
  expect(selectAll).toBePartiallyChecked();
  expect(selectAll).not.toBeChecked();

  rerender(
    <div data-testid="scroller">
      <RegulationList
        files={files}
        currentFile={files[2]}
        selectedFileIds={new Set(files.map(item => item.id))}
        isTabOpen={() => null}
        isLoading={false}
        onFileClick={vi.fn()}
        onContextMenu={vi.fn()}
        onToggleSelect={vi.fn()}
        onToggleSelectAll={vi.fn()}
        onBatchDelete={vi.fn()}
        onBatchReport={vi.fn()}
      />
    </div>,
  );

  expect(screen.getAllByRole('article')).toHaveLength(2);
  expect(screen.getByRole('checkbox', { name: /已选\s*40\s*项/ })).toBeChecked();
  expect(virtualMock.options?.count).toBe(40);
  expect(virtualMock.options?.overscan).toBe(8);
  expect(virtualMock.options?.estimateSize(0)).toBe(96);
  expect(virtualMock.options?.getItemKey(2)).toBe('f2');
  expect(virtualMock.options?.getScrollElement()).toBe(screen.getByTestId('scroller'));
});
