import React, { useEffect } from 'react';
import MainLayout from '../components/MainLayout';
import CompanySetupWizard from '../components/CompanySetupWizard';
import CompanySelectionScreen from '../components/CompanySelectionScreen';
import { ErrorBoundary, LoadingSpinner, ToastContainer } from '../components/ui';
import { useThemeStore } from '../store/themeStore';
import { useRegulationStore } from '../store/regulationStore';
import { useSettingsStore } from '../store/settingsStore';
import { useCompanyStore } from '../store/companyStore';
import './index.css';

function App() {
  const isDarkMode = useThemeStore(s => s.isDarkMode);
  const loadRegulationFiles = useRegulationStore(s => s.loadRegulationFiles);
  const refreshModelStatus = useRegulationStore(s => s.refreshModelStatus);
  const loadSettings = useSettingsStore(s => s.loadSettings);
  const needsSetup = useCompanyStore(s => s.needsSetup);
  const startupState = useCompanyStore(s => s.startupState);
  const loadCompanyConfig = useCompanyStore(s => s.loadCompanyConfig);
  const companyLoading = useCompanyStore(s => s.isLoading);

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
        <ToastContainer />
      </div>
    );
  }

  const stateType = startupState?.type;

  if (stateType === 'first_time') {
    return (
      <ErrorBoundary>
        <CompanySetupWizard />
        <ToastContainer />
      </ErrorBoundary>
    );
  }

  if (stateType === 'company_selection') {
    return (
      <ErrorBoundary>
        <CompanySelectionScreen mode="selection" />
        <ToastContainer />
      </ErrorBoundary>
    );
  }

  if (stateType === 'config_recovery') {
    return (
      <ErrorBoundary>
        <CompanySelectionScreen mode="recovery" />
        <ToastContainer />
      </ErrorBoundary>
    );
  }

  if (!needsSetup) {
    return (
      <ErrorBoundary>
        <MainLayout />
        <ToastContainer />
      </ErrorBoundary>
    );
  }

  return (
    <ErrorBoundary>
      <CompanySetupWizard />
      <ToastContainer />
    </ErrorBoundary>
  );
}

export default App;
