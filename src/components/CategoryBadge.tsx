import React from 'react';

interface CategoryBadgeProps {
  categoryName: string | null;
  parentCategoryName?: string | null;
  size?: 'sm' | 'md';
}

// 分类颜色映射
const CATEGORY_COLORS: Record<string, { bg: string; text: string; border: string }> = {
  '安全类': { bg: 'rgba(245, 158, 11, 0.1)', text: '#f59e0b', border: 'rgba(245, 158, 11, 0.3)' },
  '环保类': { bg: 'rgba(34, 197, 94, 0.1)', text: '#22c55e', border: 'rgba(34, 197, 94, 0.3)' },
  '职业健康类': { bg: 'rgba(59, 130, 246, 0.1)', text: '#3b82f6', border: 'rgba(59, 130, 246, 0.3)' },
  '特种设备类': { bg: 'rgba(245, 158, 11, 0.1)', text: '#f59e0b', border: 'rgba(245, 158, 11, 0.3)' },
  '消防类': { bg: 'rgba(239, 68, 68, 0.1)', text: '#ef4444', border: 'rgba(239, 68, 68, 0.3)' },
  '未分类': { bg: 'rgba(156, 163, 175, 0.1)', text: '#9ca3af', border: 'rgba(156, 163, 175, 0.3)' },
};

const DEFAULT_COLOR = { bg: 'rgba(156, 163, 175, 0.1)', text: '#9ca3af', border: 'rgba(156, 163, 175, 0.3)' };

const CategoryBadge: React.FC<CategoryBadgeProps> = ({ categoryName, parentCategoryName, size = 'sm' }) => {
  if (!categoryName) return null;

  const colors = CATEGORY_COLORS[categoryName] || DEFAULT_COLOR;
  const isSmall = size === 'sm';

  return (
    <span
      className={`inline-flex items-center rounded-md font-medium ${isSmall ? 'px-1.5 py-0.5 text-[10px]' : 'px-2 py-1 text-xs'}`}
      style={{
        backgroundColor: colors.bg,
        color: colors.text,
        border: `1px solid ${colors.border}`,
      }}
    >
      {parentCategoryName && (
        <span className="mr-1 opacity-60">{parentCategoryName} /</span>
      )}
      {categoryName}
    </span>
  );
};

export default CategoryBadge;
