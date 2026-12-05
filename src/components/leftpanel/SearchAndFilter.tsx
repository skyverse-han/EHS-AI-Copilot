import { translate } from '@/i18n/translate';
import React from 'react';
import { Category } from '@/types';

interface SearchAndFilterProps {
  searchTerm: string;
  onSearchChange: (v: string) => void;
  parentCategories: Category[];
  childCategories: Category[];
  selectedCategoryId: string | null;
  onSelectCategory: (id: string | null) => void;
  categoryCountMap: Map<string, number>;
}

const SearchAndFilter: React.FC<SearchAndFilterProps> = ({
  searchTerm,
  onSearchChange,
  parentCategories,
  childCategories,
  selectedCategoryId,
  onSelectCategory,
  categoryCountMap,
}) => {
  return (
    <>
      <div className="relative">
        <svg className="absolute left-3 top-1/2 -translate-y-1/2 text-text-muted" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>
        </svg>
        <input
          type="text"
          placeholder={translate("搜索法规...")}
          value={searchTerm}
          onChange={e => onSearchChange(e.target.value)}
          className="w-full pl-9 pr-3 py-2 bg-bg-dark border border-border rounded-xl text-xs text-text-primary placeholder-text-muted focus:outline-none focus:border-accent-primary/50 transition-colors"
        />
      </div>

      {/* 分类筛选 */}
      {parentCategories.length > 0 && (
        <div className="mt-2">
          <div className="flex flex-wrap gap-1.5">
            <button
              onClick={() => onSelectCategory(null)}
              aria-pressed={!selectedCategoryId}
              className={`motion-control px-2 py-1 rounded-lg text-[11px] font-medium ${
                !selectedCategoryId
                  ? 'bg-accent-primary text-white'
                  : 'bg-bg-dark text-text-muted hover:text-text-secondary hover:bg-bg-hover'
              }`}
            >
              {translate("全部")}
            </button>
            {parentCategories.map(cat => {
              const count = categoryCountMap.get(cat.id) || 0;
              return (
                <button
                  key={cat.id}
                  onClick={() => onSelectCategory(selectedCategoryId === cat.id ? null : cat.id)}
                  aria-pressed={selectedCategoryId === cat.id}
                  className={`motion-control px-2 py-1 rounded-lg text-[11px] font-medium ${
                    selectedCategoryId === cat.id
                      ? 'bg-accent-primary text-white'
                      : 'bg-bg-dark text-text-muted hover:text-text-secondary hover:bg-bg-hover'
                  }`}
                >
                  {translate(cat.name)}
                  {count > 0 && <span key={count} className="motion-number ml-1 opacity-60">({count})</span>}
                </button>
              );
            })}
          </div>

          {/* 二级分类 */}
          {childCategories.length > 0 && (
            <div className="flex flex-wrap gap-1.5 mt-1.5">
              {childCategories.map(cat => {
                const count = categoryCountMap.get(cat.id) || 0;
                return (
                  <button
                    key={cat.id}
                    onClick={() => onSelectCategory(selectedCategoryId === cat.id ? selectedCategoryId : cat.id)}
                    aria-pressed={selectedCategoryId === cat.id}
                    className={`motion-control px-2 py-1 rounded-lg text-[10px] font-medium ${
                      selectedCategoryId === cat.id
                        ? 'bg-accent-primary/80 text-white'
                        : 'bg-bg-dark/50 text-text-muted hover:text-text-secondary hover:bg-bg-hover'
                    }`}
                  >
                    {translate(cat.name)}
                    {count > 0 && <span key={count} className="motion-number ml-1 opacity-60">({count})</span>}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </>
  );
};

export default SearchAndFilter;
