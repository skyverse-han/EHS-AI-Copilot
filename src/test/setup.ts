import '@testing-library/jest-dom';
import { vi } from 'vitest';

// 移除重复的 Window.electronAPI 声明（已在 regulationStore.ts 中统一定义）

Object.defineProperty(window, 'electronAPI', {
  value: {
    getRegulationFiles: vi.fn(() => Promise.resolve({ success: true, data: [] })),
    addRegulationFile: vi.fn(() => Promise.resolve({ success: true })),
    deleteRegulationFile: vi.fn(() => Promise.resolve({ success: true })),
    batchDeleteFiles: vi.fn(() => Promise.resolve({ success: true })),
    getArticles: vi.fn(() => Promise.resolve({ success: true, data: [] })),
    updateArticleStatus: vi.fn(() => Promise.resolve({ success: true })),
    getReports: vi.fn(() => Promise.resolve({ success: true, data: [] })),
    generateReport: vi.fn(() => Promise.resolve({ success: true })),
    deleteReport: vi.fn(() => Promise.resolve({ success: true })),
    exportReport: vi.fn(() => Promise.resolve({ success: true })),
    getSettings: vi.fn(() => Promise.resolve({ success: true, data: {} })),
    saveSettings: vi.fn(() => Promise.resolve({ success: true })),
    showOpenDialog: vi.fn(() => Promise.resolve({ canceled: true })),
    showSaveDialog: vi.fn(() => Promise.resolve({ canceled: true })),
    syncToVault: vi.fn(() => Promise.resolve({ success: true })),
    computeSimilarity: vi.fn(() => Promise.resolve({ success: true, data: 0.5 })),
    getModelStatus: vi.fn(() => Promise.resolve({ success: true, data: { ready: false } })),
  },
  writable: true,
});
