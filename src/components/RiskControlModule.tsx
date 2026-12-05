import { translate, translateValue } from '@/i18n/translate';
import RemediationWorkspace from './remediation/RemediationWorkspace';
import { useRemediationStore } from '../store/remediationStore';
import React, { useEffect } from 'react';
import { useUIStore } from '../store/uiStore';
import { useDualPreventionStore } from '../store/dualPreventionStore';
import { useCompanyStore } from '../store/companyStore';
import { getCurrentCompanySession } from '../renderer/api/companySession';
import ModuleSwitcher from './ModuleSwitcher';
import CompanyInfoForm from './risk-control/CompanyInfoForm';
import ActivityList from './risk-control/ActivityList';
import RiskEvaluation from './risk-control/RiskEvaluation';
import ControlMeasures from './risk-control/ControlMeasures';
import InspectionTable from './risk-control/InspectionTable';

// 步骤配置
const STEPS = [
  { id: 1, name: '企业信息录入', icon: 'building' },
  { id: 2, name: '作业活动梳理', icon: 'list' },
  { id: 3, name: '危险源辨识与风险评价', icon: 'warning' },
  { id: 4, name: '管控措施生成', icon: 'shield' },
  { id: 5, name: '隐患排查表生成', icon: 'clipboard' },
];

// 步骤图标组件
const StepIcon: React.FC<{ icon: string; isActive: boolean; isCompleted: boolean }> = ({ icon, isActive, isCompleted }) => {
  const iconColor = isCompleted ? 'text-green-500' : isActive ? 'text-accent-primary' : 'text-text-muted';

  switch (icon) {
    case 'building':
      return (
        <svg className={iconColor} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <path d="M3 21h18M3 7v14M21 7v14M6 21V10M10 21V10M14 21V10M18 21V10M12 3l9 4H3l9-4z"/>
        </svg>
      );
    case 'list':
      return (
        <svg className={iconColor} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/>
          <line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/>
        </svg>
      );
    case 'warning':
      return (
        <svg className={iconColor} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/>
          <line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>
        </svg>
      );
    case 'shield':
      return (
        <svg className={iconColor} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>
        </svg>
      );
    case 'clipboard':
      return (
        <svg className={iconColor} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <path d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2"/>
          <rect x="9" y="3" width="6" height="4" rx="1"/>
        </svg>
      );
    default:
      return null;
  }
};

/** 风险分级管控 — 左侧面板 */
const RiskLeftPanel: React.FC = () => {
  const setShowSettings = useUIStore(s => s.setShowSettings);
  const currentStep = useDualPreventionStore(state => state.currentStep);
  const setCurrentStep = useDualPreventionStore(state => state.setCurrentStep);
  const companyProfile = useDualPreventionStore(state => state.companyProfile);
  const activities = useDualPreventionStore(state => state.activities);
  const riskItems = useDualPreventionStore(state => state.riskItems);

  return (
    <div className="h-full bg-bg-darkest flex flex-col select-none">
      {/* Brand header */}
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-4 pb-3">
        <div className="flex items-center justify-between mb-4">
          <ModuleSwitcher />
          <button
            onClick={() => setShowSettings(true)}
            className="w-7 h-7 flex items-center justify-center rounded-lg text-text-muted hover:text-text-primary hover:bg-bg-hover motion-control"
            title={translate("设置")}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <circle cx="12" cy="12" r="3"/><path d="M12 1v2M12 21v2M4.22 4.22l1.42 1.42M18.36 18.36l1.42 1.42M1 12h2M21 12h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42"/>
            </svg>
          </button>
        </div>

        {/* 企业信息摘要 */}
        {companyProfile && (
          <div className="mb-4 p-3 bg-bg-dark rounded-lg">
            <h3 className="mb-1 break-words text-sm font-medium text-text-heading">{translateValue(companyProfile.name)}</h3>
            <p className="break-words text-xs text-text-muted">
              {translateValue(companyProfile.industry)} · {translateValue(companyProfile.scale)}
            </p>
          </div>
        )}

        {/* 步骤导航 */}
        <div className="space-y-1">
          {STEPS.map(step => {
            const isActive = step.id === currentStep;
            const isCompleted = step.id < currentStep;
            const isDisabled = step.id > currentStep + 1;

            return (
              <button
                key={step.id}
                onClick={() => !isDisabled && setCurrentStep(step.id as 1 | 2 | 3 | 4 | 5)}
                disabled={isDisabled}
                aria-current={isActive ? 'step' : undefined}
                className={`w-full flex items-center min-h-11 gap-3 px-3 py-2 rounded-lg text-left motion-control ${
                  isActive
                    ? 'bg-accent-primary/10 text-accent-primary'
                    : isCompleted
                    ? 'text-green-500 hover:bg-bg-hover'
                    : isDisabled
                    ? 'text-text-muted/50 cursor-not-allowed'
                    : 'text-text-secondary hover:bg-bg-hover hover:text-text-primary'
                }`}
              >
                <StepIcon icon={step.icon} isActive={isActive} isCompleted={isCompleted} />
                <div className="flex-1 min-w-0">
                  <div className="break-words text-sm font-medium leading-snug">{translate(step.name)}</div>
                  {step.id === 2 && activities.length > 0 && (
                    <div className="text-xs text-text-muted">{activities.length} {translate("项活动")}</div>
                  )}
                  {step.id === 3 && riskItems.length > 0 && (
                    <div className="text-xs text-text-muted">{riskItems.length} {translate("项风险")}</div>
                  )}
                </div>
                {isCompleted && (
                  <svg className="w-4 h-4 text-green-500" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <polyline points="20 6 9 17 4 12"/>
                  </svg>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* 底部统计 */}
      <div className="mt-auto px-4 py-3 border-t border-border">
        <div className="grid grid-cols-2 gap-2 text-xs">
          <div className="text-center p-2 bg-bg-dark rounded">
            <div className="text-text-muted">{translate("作业活动")}</div>
            <div className="text-text-heading font-medium motion-number">{activities.length}</div>
          </div>
          <div className="text-center p-2 bg-bg-dark rounded">
            <div className="text-text-muted">{translate("风险条目")}</div>
            <div className="text-text-heading font-medium motion-number">{riskItems.length}</div>
          </div>
        </div>
      </div>
    </div>
  );
};

/** 风险分级管控 — 中间主内容区 */
const RiskCenterPanel: React.FC = () => {
  const workspace = useRemediationStore(s => s.workspace);
  const currentStep = useDualPreventionStore(state => state.currentStep);
  const setCurrentStep = useDualPreventionStore(state => state.setCurrentStep);
  const activeCompany = useCompanyStore(s => s.activeCompany);
  const loadCompanyProfile = useDualPreventionStore(s => s.loadCompanyProfile);
  const loadActivities = useDualPreventionStore(s => s.loadActivities);
  const session = getCurrentCompanySession();

  useEffect(() => {
    if (!activeCompany?.id) return;
    void (async () => {
      await loadCompanyProfile(activeCompany.id);
      await loadActivities();
    })();
  }, [activeCompany?.id, session.revision, loadCompanyProfile, loadActivities]);

  // 处理下一步
  const handleNext = () => {
    if (currentStep < 5) {
      setCurrentStep((currentStep + 1) as 1 | 2 | 3 | 4 | 5);
    }
  };

  // 处理上一步
  const handlePrev = () => {
    if (currentStep > 1) {
      setCurrentStep((currentStep - 1) as 1 | 2 | 3 | 4 | 5);
    }
  };

  // 渲染当前步骤内容
  const renderStepContent = () => {
    switch (currentStep) {
      case 1:
        return <CompanyInfoForm onNext={handleNext} />;
      case 2:
        return <ActivityList onNext={handleNext} onPrev={handlePrev} />;
      case 3:
        return <RiskEvaluation onNext={handleNext} onPrev={handlePrev} />;
      case 4:
        return <ControlMeasures onNext={handleNext} onPrev={handlePrev} />;
      case 5:
        return <InspectionTable onNext={handleNext} onPrev={handlePrev} />;
      default:
        return null;
    }
  };

  return (
    <div className="h-full bg-bg-dark flex flex-col">
      {/* 步骤标题栏 */}
      <div className="shrink-0 px-4 py-3 sm:px-6 border-b border-border">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-lg font-semibold text-text-heading">
              <span className="break-words">{workspace ? translate('检查与整改') : translate(STEPS[currentStep - 1].name)}</span>
            </h2>
            {!workspace && <p className="text-sm text-text-muted">{translate("步骤")} <span key={currentStep} className="motion-feedback motion-number inline-block">{currentStep}</span> / {STEPS.length}</p>}
          </div>
          <div className="flex gap-2">
            <button
              onClick={handlePrev}
              disabled={currentStep === 1}
              className="px-4 py-2 text-sm border border-border rounded-lg text-text-secondary hover:text-text-primary hover:border-accent-primary/50 motion-control disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {translate("上一步")}
            </button>
            <button
              onClick={handleNext}
              disabled={currentStep === 5}
              className="px-4 py-2 text-sm bg-accent-primary text-white rounded-lg hover:bg-accent-primary/80 motion-control disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {translate("下一步")}
            </button>
          </div>
        </div>
      </div>

      <button className="motion-control min-h-11 p-3 text-accent-primary hover:bg-bg-hover" onClick={() => useRemediationStore.setState({workspace: !workspace})}>{workspace ? translate('返回风险步骤') : translate('检查与整改')}</button>
      {/* 步骤内容 */}
      <div className="flex-1 overflow-y-auto">
        <div key={workspace ? 'remediation' : currentStep} className="motion-content h-full">
          {workspace ? <RemediationWorkspace /> : renderStepContent()}
        </div>
      </div>
    </div>
  );
};

/** 风险分级管控 — 右侧信息区 */
const RiskRightPanel: React.FC = () => {
  const currentStep = useDualPreventionStore(state => state.currentStep);
  const companyProfile = useDualPreventionStore(state => state.companyProfile);
  const activities = useDualPreventionStore(state => state.activities);
  const riskItems = useDualPreventionStore(state => state.riskItems);

  // 根据当前步骤显示相关信息
  const renderContent = () => {
    switch (currentStep) {
      case 1:
        return (
          <div className="space-y-4">
            <h3 className="text-sm font-semibold text-text-heading">{translate("企业风险画像")}</h3>
            {companyProfile?.riskTags && companyProfile.riskTags.length > 0 ? (
              <div className="space-y-2">
                {companyProfile.riskTags.map((tag, index) => (
                  <div key={index} className="flex items-center gap-2 p-2 bg-bg-dark rounded">
                    <div className="w-2 h-2 rounded-full bg-yellow-500"/>
                    <span className="text-sm text-text-secondary">{tag}</span>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-text-muted">{translate("完成企业信息录入后，AI将生成风险标签")}</p>
            )}
          </div>
        );
      case 2:
        return (
          <div className="space-y-4">
            <h3 className="text-sm font-semibold text-text-heading">{translate("作业活动统计")}</h3>
            <div className="grid grid-cols-1 gap-2">
              <div className="p-3 bg-bg-dark rounded">
                <div className="text-xs text-text-muted">{translate("常规作业")}</div>
                <div className="text-lg font-medium text-text-heading">
                  {activities.filter(a => a.activityType === 'regular').length}
                </div>
              </div>
              <div className="p-3 bg-bg-dark rounded">
                <div className="text-xs text-text-muted">{translate("非常规作业")}</div>
                <div className="text-lg font-medium text-text-heading">
                  {activities.filter(a => a.activityType === 'unusual').length}
                </div>
              </div>
              <div className="p-3 bg-bg-dark rounded">
                <div className="text-xs text-text-muted">{translate("紧急作业")}</div>
                <div className="text-lg font-medium text-text-heading">
                  {activities.filter(a => a.activityType === 'emergency').length}
                </div>
              </div>
            </div>
          </div>
        );
      case 3:
        return (
          <div className="space-y-4">
            <h3 className="text-sm font-semibold text-text-heading">{translate("风险等级分布")}</h3>
            <div className="grid grid-cols-2 gap-2">
              <div className="p-3 bg-red-500/10 rounded">
                <div className="text-xs text-red-500">{translate("红色（重大）")}</div>
                <div className="text-lg font-medium text-red-500">
                  {riskItems.filter(r => r.riskLevel === 'red').length}
                </div>
              </div>
              <div className="p-3 bg-orange-500/10 rounded">
                <div className="text-xs text-orange-500">{translate("橙色（较大）")}</div>
                <div className="text-lg font-medium text-orange-500">
                  {riskItems.filter(r => r.riskLevel === 'orange').length}
                </div>
              </div>
              <div className="p-3 bg-yellow-500/10 rounded">
                <div className="text-xs text-yellow-500">{translate("黄色（一般）")}</div>
                <div className="text-lg font-medium text-yellow-500">
                  {riskItems.filter(r => r.riskLevel === 'yellow').length}
                </div>
              </div>
              <div className="p-3 bg-blue-500/10 rounded">
                <div className="text-xs text-blue-500">{translate("蓝色（低）")}</div>
                <div className="text-lg font-medium text-blue-500">
                  {riskItems.filter(r => r.riskLevel === 'blue').length}
                </div>
              </div>
            </div>
          </div>
        );
      default:
        return (
          <div className="flex flex-col items-center justify-center h-full text-center px-4">
            <p className="text-xs text-text-muted">{translate("选择左侧项目查看详情")}</p>
          </div>
        );
    }
  };

  return (
    <div className="h-full bg-bg-darkest flex flex-col select-none">
      <div className="px-4 pt-4 pb-3 border-b border-border">
        <h2 className="text-sm font-semibold text-text-heading">{translate("风险信息")}</h2>
      </div>
      <div className="flex-1 overflow-y-auto px-4 py-4">
        <div key={currentStep} className="motion-content h-full">{renderContent()}</div>
      </div>
    </div>
  );
};

export { RiskLeftPanel, RiskCenterPanel, RiskRightPanel };
