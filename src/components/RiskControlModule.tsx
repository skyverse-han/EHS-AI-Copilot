import React, { useState } from 'react';
import { useUIStore } from '../store/uiStore';
import ModuleSwitcher from './ModuleSwitcher';

/** 风险分级管控 — 左侧面板 */
const RiskLeftPanel: React.FC = () => {
  const [activeGroup, setActiveGroup] = useState<'hazards' | 'assessments'>('hazards');
  const setShowSettings = useUIStore(s => s.setShowSettings);

  return (
    <div className="h-full bg-bg-darkest flex flex-col select-none">
      {/* Brand header — 与主模块保持一致 */}
      <div className="px-4 pt-4 pb-3">
        <div className="flex items-center justify-between mb-4">
          <ModuleSwitcher />
          <button
            onClick={() => setShowSettings(true)}
            className="w-7 h-7 flex items-center justify-center rounded-lg text-text-muted hover:text-text-primary hover:bg-bg-hover transition-colors"
            title="设置"
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <circle cx="12" cy="12" r="3"/><path d="M12 1v2M12 21v2M4.22 4.22l1.42 1.42M18.36 18.36l1.42 1.42M1 12h2M21 12h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42"/>
            </svg>
          </button>
        </div>

        {/* Tab switcher */}
        <div className="flex bg-bg-dark rounded-xl p-0.5 mb-3">
          <button
            onClick={() => setActiveGroup('hazards')}
            className={`flex-1 px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
              activeGroup === 'hazards'
                ? 'bg-bg-card text-text-heading shadow-sm'
                : 'text-text-muted hover:text-text-secondary'
            }`}
          >
            危害因素
          </button>
          <button
            onClick={() => setActiveGroup('assessments')}
            className={`flex-1 px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
              activeGroup === 'assessments'
                ? 'bg-bg-card text-text-heading shadow-sm'
                : 'text-text-muted hover:text-text-secondary'
            }`}
          >
            风险评估
          </button>
        </div>
      </div>

      {/* 内容区 — 占位 */}
      <div className="flex-1 overflow-y-auto px-4 pb-4">
        <div className="flex flex-col items-center justify-center h-full text-center">
          <div className="w-16 h-16 rounded-2xl bg-bg-card flex items-center justify-center mb-4">
            <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="text-text-muted">
              <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/>
              <line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>
            </svg>
          </div>
          <h3 className="text-sm font-medium text-text-heading mb-1">风险分级管控</h3>
          <p className="text-xs text-text-muted max-w-[200px]">
            {activeGroup === 'hazards' ? '危害因素识别与分类管理功能开发中' : '风险评估与等级划分功能开发中'}
          </p>
        </div>
      </div>
    </div>
  );
};

/** 风险分级管控 — 中间主内容区 */
const RiskCenterPanel: React.FC = () => (
  <div className="h-full bg-bg-dark flex flex-col">
    <div className="flex-1 flex items-center justify-center">
      <div className="text-center">
        <div className="w-20 h-20 rounded-2xl bg-bg-card flex items-center justify-center mx-auto mb-4">
          <svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.2" className="text-text-muted">
            <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/>
            <line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>
          </svg>
        </div>
        <h2 className="text-lg font-semibold text-text-heading mb-2">风险分级管控</h2>
        <p className="text-sm text-text-muted max-w-md mx-auto leading-relaxed">
          本模块用于企业危害因素识别、风险等级评估与分级管控。<br/>
          功能正在开发中，敬请期待。
        </p>
      </div>
    </div>
  </div>
);

/** 风险分级管控 — 右侧信息区 */
const RiskRightPanel: React.FC = () => (
  <div className="h-full bg-bg-darkest flex flex-col select-none">
    <div className="px-4 pt-4 pb-3 border-b border-border">
      <h2 className="text-sm font-semibold text-text-heading">风险信息</h2>
    </div>
    <div className="flex-1 flex items-center justify-center px-4">
      <p className="text-xs text-text-muted text-center">选择左侧项目查看详情</p>
    </div>
  </div>
);

export { RiskLeftPanel, RiskCenterPanel, RiskRightPanel };
