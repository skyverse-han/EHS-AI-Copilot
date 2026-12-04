import { afterEach, expect, it, vi } from 'vitest';
import { resetSettingsStore, useSettingsStore } from './settingsStore';

const originalAPI = window.electronAPI;
afterEach(() => { window.electronAPI = originalAPI; resetSettingsStore(); });

it('启动读取设置不调用相对路径写入或额外重载', async () => {
  const getSettings = vi.fn().mockResolvedValue({ success: true, data: { vaultPath: '' } });
  const setVaultPath = vi.fn();
  const getVaultPath = vi.fn();
  window.electronAPI = { ...originalAPI, getSettings, setVaultPath, getVaultPath };
  await useSettingsStore.getState().loadSettings();
  expect(getSettings).toHaveBeenCalledTimes(1);
  expect(setVaultPath).not.toHaveBeenCalled();
  expect(getVaultPath).not.toHaveBeenCalled();
  expect(useSettingsStore.getState().isLoading).toBe(false);
});
