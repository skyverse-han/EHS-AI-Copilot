import React, { useEffect } from 'react';
import { BrowserRouter as Router, Routes, Route } from 'react-router-dom';
import MainLayout from '../components/MainLayout';
import VaultSetup from '../components/VaultSetup';
import { useThemeStore } from '../store/themeStore';
import { useRegulationStore } from '../store/regulationStore';
import { useSettingsStore } from '../store/settingsStore';
import './index.css';

function App() {
  const { isDarkMode } = useThemeStore();
  const { loadRegulationFiles, refreshModelStatus } = useRegulationStore();
  const { loadSettings, settings } = useSettingsStore();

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
    loadSettings();
    loadRegulationFiles();
    refreshModelStatus();
  }, []);

  const showSetup = !settings.vaultPath && false; // 暂时跳过 setup 页面

  return (
    <Router>
      <Routes>
        <Route path="/setup" element={<VaultSetup />} />
        <Route path="/" element={showSetup ? <VaultSetup /> : <MainLayout />} />
      </Routes>
    </Router>
  );
}

export default App;
