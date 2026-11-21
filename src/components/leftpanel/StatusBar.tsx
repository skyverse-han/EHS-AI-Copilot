import React from 'react';

interface StatusBarProps {
  modelStatus: { ready: boolean; error: string | null; path: string };
  dataPath: string | undefined;
  onOpenSettings: () => void;
}

const StatusBar: React.FC<StatusBarProps> = ({ modelStatus, dataPath, onOpenSettings }) => {
  return (
    <>
      <button
        onClick={onOpenSettings}
        className="flex items-center gap-2 mb-1 w-full text-left hover:opacity-80 transition-opacity"
        title="点击打开设置配置语义模型"
      >
        <div className={`w-2 h-2 rounded-full ${modelStatus.ready ? 'bg-success' : modelStatus.error ? 'bg-danger' : 'bg-text-muted'}`} />
        <span className="text-[11px] text-text-muted">
          本地模型: {modelStatus.ready ? '就绪' : modelStatus.error ? '加载失败' : '未配置'}
        </span>
      </button>
      <div className="text-[11px] text-text-muted truncate">数据存储: {dataPath || '未设置'}</div>
    </>
  );
};

export default StatusBar;
