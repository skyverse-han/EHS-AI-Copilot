import '@testing-library/jest-dom';
import { beforeAll, vi } from 'vitest';

// `Window.electronAPI` 唯一声明来自 `src/contracts/electronApi.ts`。

const electronApiMock = {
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
  showOpenDialog: vi.fn(() => Promise.resolve({ success: true, data: { canceled: true, filePaths: [] } })),
  showSaveDialog: vi.fn(() => Promise.resolve({ success: true, data: { canceled: true } })),
  syncToVault: vi.fn(() => Promise.resolve({ success: true })),
  computeSimilarity: vi.fn(() => Promise.resolve({ success: true, data: 0.5 })),
  getModelStatus: vi.fn(() => Promise.resolve({ success: true, data: { ready: false } })),
};

const testGlobal = typeof window !== 'undefined' ? window : globalThis;

Object.defineProperty(testGlobal, 'electronAPI', {
  value: electronApiMock,
  writable: true,
});

// 等测试文件的模块 mock 生效后，沿用 renderer 的显式初始化。
beforeAll(async () => {
  if (typeof window === 'undefined') return;
  const { registerCompanyStoreResets } = await import('../renderer/api/registerCompanyStoreResets');
  registerCompanyStoreResets();
});
