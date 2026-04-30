import React, { useEffect } from 'react';
import { BrowserRouter as Router, Routes, Route } from 'react-router-dom';
import MainLayout from '../components/MainLayout';
import VaultSetup from '../components/VaultSetup';
import { useThemeStore } from '../store/themeStore';
import './index.css';

function App() {
  const { isDarkMode } = useThemeStore();

  useEffect(() => {
    // 根据主题模式设置body的类名
    if (isDarkMode) {
      document.body.classList.add('dark');
      document.body.classList.remove('light');
    } else {
      document.body.classList.add('light');
      document.body.classList.remove('dark');
    }
  }, [isDarkMode]);

  return (
    <Router>
      <Routes>
        <Route path="/setup" element={<VaultSetup />} />
        <Route path="/" element={<MainLayout />} />
      </Routes>
    </Router>
  );
}

export default App;
