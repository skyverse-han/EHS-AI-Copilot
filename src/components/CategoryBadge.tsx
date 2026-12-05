import React from 'react';
import { translate } from '@/i18n/translate';

interface CategoryBadgeProps {
  categoryName: string | null;
  parentCategoryName?: string | null;
  size?: 'sm' | 'md';
}

// 分类颜色映射
const CATEGORY_COLORS: Record<string, { bg: string; text: string; border: string }> = {
  '安全类': { bg: 'rgba(217, 119, 87, 0.12)', text: '#d97757', border: 'rgba(217, 119, 87, 0.3)' },
  '环保类': { bg: 'rgba(120, 140, 93, 0.12)', text: '#788c5d', border: 'rgba(120, 140, 93, 0.3)' },
  '职业健康类': { bg: 'rgba(106, 155, 204, 0.12)', text: '#6a9bcc', border: 'rgba(106, 155, 204, 0.3)' },
  '特种设备类': { bg: 'rgba(217, 119, 87, 0.12)', text: '#d97757', border: 'rgba(217, 119, 87, 0.3)' },
  '消防类': { bg: 'rgba(199, 92, 63, 0.12)', text: '#c75c3f', border: 'rgba(199, 92, 63, 0.3)' },
  '未分类': { bg: 'rgba(176, 174, 165, 0.12)', text: '#b0aea5', border: 'rgba(176, 174, 165, 0.3)' },
};

const DEFAULT_COLOR = { bg: 'rgba(176, 174, 165, 0.12)', text: '#b0aea5', border: 'rgba(176, 174, 165, 0.3)' };

const CategoryBadge: React.FC<CategoryBadgeProps> = ({ categoryName, parentCategoryName, size = 'sm' }) => {
  if (!categoryName) return null;

  const colors = CATEGORY_COLORS[categoryName] || DEFAULT_COLOR;
  const isSmall = size === 'sm';

  return (
    <span
      className={`inline-flex max-w-full items-center rounded-md font-medium leading-tight ${isSmall ? 'px-1.5 py-0.5 text-[10px]' : 'px-2 py-1 text-xs'}`}
      style={{
        backgroundColor: colors.bg,
        color: colors.text,
        border: `1px solid ${colors.border}`,
      }}
    >
      {parentCategoryName && (
        <span className="mr-1 break-words opacity-60">{translate(parentCategoryName)} /</span>
      )}
      <span className="break-words">{translate(categoryName)}</span>
    </span>
  );
};

export default CategoryBadge;
