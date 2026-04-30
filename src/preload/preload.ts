import { contextBridge, ipcRenderer } from 'electron';

// 安全暴露API给渲染进程
contextBridge.exposeInMainWorld('electronAPI', {
  // 法规文件相关
  getRegulationFiles: () => ipcRenderer.invoke('get-regulation-files'),
  getArticles: (regulationFileId: string) => ipcRenderer.invoke('get-articles', regulationFileId),
  updateArticleStatus: (articleId: string, isCompliant: boolean | null, method: 'manual' | 'auto', confidence?: number) => 
    ipcRenderer.invoke('update-article-status', articleId, isCompliant, method, confidence),
  
  // 文件系统相关
  showOpenDialog: (options: Electron.OpenDialogOptions) => ipcRenderer.invoke('show-open-dialog', options),
  
  // 数据库相关
  executeQuery: (query: string, params: any[]) => ipcRenderer.invoke('execute-query', query, params),
});
