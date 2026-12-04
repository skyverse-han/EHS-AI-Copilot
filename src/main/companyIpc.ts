import { ipcMain } from 'electron';
import fs from 'fs-extra';
import log from 'electron-log';
import type { StartupState } from '../types';
import { closeDB } from '../db/database';
import { prepareCompanyVaultForMove } from '../db/settings';
import {
  readConfig, writeConfig, createCompany, switchCompany as configSwitchCompany,
  deleteCompany, stageCompanyDeletion, updateCompanyDataPath, rollbackCompanyDataPath,
  getActiveCompany, scanForCompanyData, recoverCompany, validateCompanyData,
  type CompanyInfo,
} from './configManager';
import { wrapIpcHandler } from './ipcWrapper';
import { companySessionGate } from './sessionGate';
import { flushVaultSync, cancelVaultSync } from './vaultSync';
import { validateSecurePath } from '../utils/pathSecurity';

interface CompanyIpcDependencies {
  getStartupState: () => StartupState;
  setStartupState: (state: StartupState) => void;
  initializeCompanyDatabase: (company: CompanyInfo) => void;
  publishCompanySession: () => void;
}

export function registerCompanyIpc({
  getStartupState,
  setStartupState,
  initializeCompanyDatabase,
  publishCompanySession,
}: CompanyIpcDependencies): void {
  ipcMain.handle('get-company-session', wrapIpcHandler('get-company-session', () => {
    return companySessionGate.getSession();
  }));

  ipcMain.handle('needs-setup', wrapIpcHandler('needs-setup', () => {
    return getStartupState().type !== 'ready';
  }));

  ipcMain.handle('get-startup-state', wrapIpcHandler('get-startup-state', () => {
    return getStartupState();
  }));

  ipcMain.handle('scan-company-data', wrapIpcHandler('scan-company-data', (_, scanPath?: string) => {
    return scanForCompanyData(scanPath);
  }));

  ipcMain.handle('recover-company', wrapIpcHandler('recover-company', (_, dataPath: string) => {
    validateSecurePath(dataPath, { checkExists: true });
    const previousConfig = readConfig();
    const previousCompany = getActiveCompany();
    const previousStartupState = getStartupState();
    let recoveredCompanyId: string | null = null;
    return companySessionGate.transition(() => recoveredCompanyId, async () => {
      await flushVaultSync();
      cancelVaultSync();
      closeDB();
      try {
        const company = recoverCompany(dataPath);
        recoveredCompanyId = company.id;
        initializeCompanyDatabase(company);
        setStartupState({ type: 'ready' });
        return company;
      } catch (error) {
        try { writeConfig(previousConfig); } catch {}
        try { closeDB(); } catch {}
        if (previousCompany) {
          try { initializeCompanyDatabase(previousCompany); } catch (reopenError) { log.error('恢复公司失败后重新打开原数据库失败:', reopenError); }
        }
        setStartupState(previousStartupState);
        throw error;
      }
    }).then(company => {
      publishCompanySession();
      return company;
    });
  }));

  ipcMain.handle('validate-company-data', wrapIpcHandler('validate-company-data', (_, dirPath: string) => {
    return validateCompanyData(dirPath);
  }));

  ipcMain.handle('get-company-config', wrapIpcHandler('get-company-config', () => {
    return readConfig();
  }));

  ipcMain.handle('get-active-company', wrapIpcHandler('get-active-company', () => {
    return getActiveCompany();
  }));

  ipcMain.handle('create-company', wrapIpcHandler('create-company', (_, info: { name: string; industry?: string; contactPerson?: string; contactEmail?: string; basePath?: string }) => {
    const activeBefore = getActiveCompany();
    if (activeBefore) {
      // 创建第二家企业时保留当前活动会话。
      return createCompany(info);
    }
    let createdCompanyId: string | null = null;
    return companySessionGate.transition(() => createdCompanyId, async () => {
      const previousStartupState = getStartupState();
      const company = createCompany(info);
      createdCompanyId = company.id;
      try {
        initializeCompanyDatabase(company);
        setStartupState({ type: 'ready' });
        return company;
      } catch (error) {
        try { closeDB(); } catch {}
        try {
          const config = readConfig();
          config.companies = config.companies.filter(c => c.id !== company.id);
          config.activeCompanyId = null;
          writeConfig(config);
        } catch {}
        try { fs.removeSync(company.dataPath); } catch (cleanupError) { log.error('首次创建企业失败后清理新数据目录失败:', cleanupError); }
        setStartupState(previousStartupState);
        throw error;
      }
    }).then(company => {
      publishCompanySession();
      return company;
    });
  }));

  ipcMain.handle('switch-company', wrapIpcHandler('switch-company', (_, id: string) => {
    const previousConfig = readConfig();
    const previousCompany = getActiveCompany();
    return companySessionGate.transition(id, async () => {
      await flushVaultSync();
      cancelVaultSync();
      closeDB();
      try {
        const company = configSwitchCompany(id);
        initializeCompanyDatabase(company);
        setStartupState({ type: 'ready' });
        return company;
      } catch (error) {
        // 目标数据库打开失败时，先恢复配置，再关闭目标连接并重开原数据库。
        try { writeConfig(previousConfig); } catch {}
        try { closeDB(); } catch {}
        if (previousCompany) {
          try { initializeCompanyDatabase(previousCompany); } catch (reopenError) { log.error('切换公司失败后重新打开原数据库失败:', reopenError); }
        }
        throw error;
      }
    }).then(company => {
      publishCompanySession();
      return company;
    });
  }));

  ipcMain.handle('delete-company', wrapIpcHandler('delete-company', (_, id: string) => {
    const beforeConfig = readConfig();
    const activeBefore = getActiveCompany();
    const deletingActive = activeBefore?.id === id;
    if (!deletingActive) {
      // 删除非活动企业时保留当前数据库连接和会话。
      deleteCompany(id);
      return getActiveCompany();
    }

    const next = beforeConfig.companies.find(c => c.id !== id) || null;
    const previousStartupState = getStartupState();
    return companySessionGate.transition(next?.id || null, async () => {
      await flushVaultSync();
      cancelVaultSync();
      closeDB();
      let staged: ReturnType<typeof stageCompanyDeletion> | undefined;
      try {
        staged = stageCompanyDeletion(id);
        const active = getActiveCompany();
        if (active) {
          initializeCompanyDatabase(active);
          setStartupState({ type: 'ready' });
        } else {
          setStartupState({ type: 'first_time' });
        }
        staged.commit();
        return active;
      } catch (error) {
        try { closeDB(); } catch {}
        try { staged?.rollback(); } catch (rollbackError) { log.error('删除公司失败，恢复公司配置/目录失败:', rollbackError); }
        try { writeConfig(beforeConfig); } catch {}
        try { if (activeBefore) initializeCompanyDatabase(activeBefore); } catch (reopenError) { log.error('删除公司失败后重新打开原数据库失败:', reopenError); }
        setStartupState(previousStartupState);
        throw error;
      }
    }).then(active => {
      publishCompanySession();
      return active;
    });
  }));

  ipcMain.handle('update-company-data-path', wrapIpcHandler('update-company-data-path', (_, id: string, newBasePath: string) => {
    const activeBefore = getActiveCompany();
    if (activeBefore?.id !== id) {
      const company = readConfig().companies.find(item => item.id === id);
      if (company) prepareCompanyVaultForMove(company.dataPath);
      return updateCompanyDataPath(id, newBasePath);
    }

    return companySessionGate.transition(id, async () => {
      await flushVaultSync();
      cancelVaultSync();
      closeDB();
      try {
        prepareCompanyVaultForMove(activeBefore.dataPath);
        const company = updateCompanyDataPath(id, newBasePath);
        initializeCompanyDatabase(company);
        setStartupState({ type: 'ready' });
        return company;
      } catch (error) {
        try { closeDB(); } catch {}
        try { rollbackCompanyDataPath(activeBefore); } catch (rollbackError) { log.error('移动公司数据失败，回滚原数据路径失败:', rollbackError); }
        try { initializeCompanyDatabase(activeBefore); } catch (reopenError) { log.error('移动公司数据失败后重新打开原数据库失败:', reopenError); }
        throw error;
      }
    }).then(company => {
      publishCompanySession();
      return company;
    });
  }));
}
