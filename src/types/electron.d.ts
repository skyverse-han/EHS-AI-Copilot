import type { ElectronAPI } from '../contracts/electronApi';

declare global {
  interface Window {
    electronAPI: ElectronAPI;
  }
}

export {};
