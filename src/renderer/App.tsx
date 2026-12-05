import { translate } from '@/i18n/translate';
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import MainLayout from '../components/MainLayout';
import CompanySetupWizard from '../components/CompanySetupWizard';
import CompanySelectionScreen from '../components/CompanySelectionScreen';
import { ErrorBoundary, LoadingSpinner, ToastContainer } from '../components/ui';
import { useThemeStore } from '../store/themeStore';
import { useRegulationStore } from '../store/regulationStore';
import { useSettingsStore } from '../store/settingsStore';
import { useCompanyStore } from '../store/companyStore';
import {
  applyCompanySession,
  CompanySession,
  getCurrentCompanySession,
  initializeCompanySession,
} from './api/companySession';
import { useLocaleStore } from '../store/localeStore';
import './index.css';

function AppScreen() {
  const isDarkMode = useThemeStore(s => s.isDarkMode);
  const loadRegulationFiles = useRegulationStore(s => s.loadRegulationFiles);
  const refreshModelStatus = useRegulationStore(s => s.refreshModelStatus);
  const loadSettings = useSettingsStore(s => s.loadSettings);
  const needsSetup = useCompanyStore(s => s.needsSetup);
  const startupState = useCompanyStore(s => s.startupState);
  const loadCompanyConfig = useCompanyStore(s => s.loadCompanyConfig);
  const companyLoading = useCompanyStore(s => s.isLoading);
  const companyError = useCompanyStore(s => s.error);
  const [session, setSession] = useState<CompanySession | null>(null);
  const [sessionLoading, setSessionLoading] = useState(true);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const restoreWorkspaceFocus = useRef(false);

  useLayoutEffect(() => {
    if (isDarkMode) {
      document.body.classList.add('dark');
      document.body.classList.remove('light');
    } else {
      document.body.classList.add('light');
      document.body.classList.remove('dark');
    }
  }, [isDarkMode]);

  useEffect(() => {
    let mounted = true;
    let eventQueue = Promise.resolve();
    const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
    const unsubscribe = api?.onCompanySessionChanged?.((nextSession) => {
      const currentSession = getCurrentCompanySession();
      if (nextSession.companyId !== currentSession.companyId || nextSession.revision !== currentSession.revision) {
        const activeElement = document.activeElement;
        restoreWorkspaceFocus.current = activeElement instanceof Element
          && Boolean(activeElement.closest('#workspace-navigation, #workspace-content, #workspace-details'));
      }
      eventQueue = eventQueue.then(async () => {
        await applyCompanySession(nextSession);
        await useCompanyStore.getState().loadCompanyConfig();
        if (mounted) {
          setSession(getCurrentCompanySession());
          setSessionError(null);
          setSessionLoading(false);
        }
      }).catch(error => {
        if (mounted) {
          setSessionError(error instanceof Error ? error.message : String(error));
          setSessionLoading(false);
        }
      });
    });

    void (async () => {
      try {
        await initializeCompanySession();
        await useCompanyStore.getState().loadCompanyConfig();
        if (mounted) {
          setSession(getCurrentCompanySession());
          setSessionLoading(false);
        }
      } catch (error) {
        if (mounted) {
          setSessionError(error instanceof Error ? error.message : String(error));
          setSessionLoading(false);
        }
      }
    })();

    return () => {
      mounted = false;
      unsubscribe?.();
    };
  }, []);

  useLayoutEffect(() => {
    if (!restoreWorkspaceFocus.current || sessionLoading || startupState?.type !== 'ready') return;
    const activeSession = getCurrentCompanySession();
    if (session?.companyId !== activeSession.companyId || session?.revision !== activeSession.revision) return;
    const workspace = document.getElementById('workspace-content');
    if (!workspace) return;
    restoreWorkspaceFocus.current = false;
    workspace.focus({ preventScroll: true });
  }, [session?.companyId, session?.revision, sessionLoading, startupState?.type]);

  useEffect(() => {
    if (sessionLoading || sessionError || !session || needsSetup || companyLoading || startupState?.type !== 'ready') return;
    const activeSession = getCurrentCompanySession();
    if (session.companyId !== activeSession.companyId || session.revision !== activeSession.revision) return;
    loadSettings();
    loadRegulationFiles();
    refreshModelStatus();
  }, [
    sessionLoading,
    sessionError,
    session?.companyId,
    session?.revision,
    needsSetup,
    companyLoading,
    startupState?.type,
    loadSettings,
    loadRegulationFiles,
    refreshModelStatus,
  ]);

  if (sessionLoading || companyLoading) {
    return (
      <div className="min-h-dvh w-full px-3 flex items-center justify-center bg-bg-dark">
        <LoadingSpinner size="lg" text={translate('正在加载企业配置...')} />
      </div>
    );
  }

  if (sessionError || companyError) {
    return (
      <div className="min-h-dvh w-full px-3 flex items-center justify-center bg-bg-dark text-text-primary">
        <div className="motion-feedback max-w-lg rounded-xl border border-border bg-bg-card p-6 text-center">
          <p role="alert" className="text-sm text-danger">{sessionError || companyError}</p>
          <button className="motion-control mt-4 rounded-lg bg-accent-primary px-4 py-2 text-sm text-white" onClick={() => {
            setSessionLoading(true);
            setSessionError(null);
            void initializeCompanySession().then(() => useCompanyStore.getState().loadCompanyConfig()).then(() => {
              setSession(getCurrentCompanySession());
              setSessionLoading(false);
            }).catch(error => {
              setSessionError(error instanceof Error ? error.message : String(error));
              setSessionLoading(false);
            });
          }}>{translate("重试")}</button>
        </div>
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

  if (!needsSetup && session?.companyId) {
    return (
      <ErrorBoundary>
        <MainLayout key={`${session.companyId}:${session.revision}`} />
      </ErrorBoundary>
    );
  }

  return (
    <ErrorBoundary>
      <CompanySetupWizard />
    </ErrorBoundary>
  );
}

export default function App() {
  const language = useLocaleStore(s => s.language);
  useEffect(() => {
    document.documentElement.lang = language === 'en' ? 'en' : 'zh-CN';
    document.title = language === 'en'
      ? 'ComplianceVault - EHS Compliance Assessment'
      : 'ComplianceVault - AI 法规合规智能体检系统';
  }, [language]);
  return (
    <>
      <AppScreen />
      <ToastContainer />
    </>
  );
}
