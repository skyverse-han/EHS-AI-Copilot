export async function restoreCompanyFromBackup(onError: (message: string) => void): Promise<boolean> {
  const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
  if (!api) {
    onError('当前环境不支持企业备份恢复');
    return false;
  }

  try {
    const selection = await api.showOpenDialog({
      title: '选择要恢复的企业备份',
      filters: [{ name: 'ComplianceVault 备份', extensions: ['zip'] }],
      properties: ['openFile'],
    });
    if (!selection.success) {
      if (selection.code !== 'USER_CANCELED') onError(selection.error || '读取备份文件选择结果失败');
      return false;
    }
    if (selection.data.canceled || selection.data.filePaths.length === 0) return false;

    const result = await api.restoreBackupAsCompany(selection.data.filePaths[0]);
    if (!result.success) {
      if (result.code !== 'USER_CANCELED') onError(result.error || '恢复企业备份失败');
      return false;
    }
    return true;
  } catch (error) {
    onError(error instanceof Error ? error.message : '恢复企业备份失败');
    return false;
  }
}
