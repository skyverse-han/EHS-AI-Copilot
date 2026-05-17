import React, { useEffect } from 'react';
import MainLayout from '../components/MainLayout';
import CompanySetupWizard from '../components/CompanySetupWizard';
import CompanySelectionScreen from '../components/CompanySelectionScreen';
import { ErrorBoundary, LoadingSpinner } from '../components/ui';
import { useThemeStore } from '../store/themeStore';
import { useRegulationStore } from '../store/regulationStore';
import { useSettingsStore } from '../store/settingsStore';
import { useCompanyStore } from '../store/companyStore';
import './index.css';

function App() {
  const { isDarkMode } = useThemeStore();
  const { loadRegulationFiles, refreshModelStatus } = useRegulationStore();
  const { loadSettings } = useSettingsStore();
  const { needsSetup, startupState, loadCompanyConfig, isLoading: companyLoading } = useCompanyStore();

  useEffect(() => {
    if (isDarkMode) {
      document.body.classList.add('dark');
      document.body.classList.remove('light');
    } else {
      document.body.classList.add('light');
      document.body.classList.remove('dark');
    }
  }, [isDarkMode]);

  useEffect(() => {
    loadCompanyConfig();
  }, [loadCompanyConfig]);

  useEffect(() => {
    if (!needsSetup && !companyLoading) {
      loadSettings();
      loadRegulationFiles();
      refreshModelStatus();
    }
  }, [needsSetup, companyLoading, loadSettings, loadRegulationFiles, refreshModelStatus]);

  if (companyLoading) {
    return (
      <div className="h-screen w-screen flex items-center justify-center bg-bg-dark">
        <LoadingSpinner size="lg" text="正在加载企业配置..." />
      </div>
    );
  }

  const stateType = startupState?.type;

  if (stateType === 'first_time') {
    return (
      <ErrorBoundary>
        <CompanySetupWizard />
      </ErrorBoundary>
    );
  }

  if (stateType === 'company_selection') {
    return (
      <ErrorBoundary>
        <CompanySelectionScreen mode="selection" />
      </ErrorBoundary>
    );
  }

  if (stateType === 'config_recovery') {
    return (
      <ErrorBoundary>
        <CompanySelectionScreen mode="recovery" />
      </ErrorBoundary>
    );
  }

  if (!needsSetup) {
    return (
      <ErrorBoundary>
        <MainLayout />
      </ErrorBoundary>
    );
  }

  return (
    <ErrorBoundary>
      <CompanySetupWizard />
    </ErrorBoundary>
  );
}

export default App;
