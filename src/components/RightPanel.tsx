import React from 'react';

const RightPanel: React.FC = () => {
  return (
    <div className="h-full bg-bg-medium flex flex-col">
      {/* 图谱工具栏 */}
      <div className="p-3 border-b border-border flex items-center">
        <h2 className="text-lg font-medium text-text-heading mr-4">关系图谱</h2>
        <div className="flex-1 relative">
          <input 
            type="text" 
            placeholder="搜索节点..." 
            className="w-full bg-bg-card border border-border rounded-md px-3 py-1 text-sm text-text-primary placeholder-text-muted"
          />
        </div>
      </div>

      {/* 图谱内容 */}
      <div className="flex-1 overflow-hidden flex items-center justify-center">
        <div className="text-center text-text-muted">
          <div className="text-6xl mb-4">🔗</div>
          <p>上传法规文件后自动生成关系图谱</p>
        </div>
      </div>

      {/* 图例和状态栏 */}
      <div className="p-2 border-t border-border text-xs text-text-muted">
        <div className="flex justify-between">
          <div>节点: 0 | 边: 0</div>
          <div>视图: 全局</div>
        </div>
      </div>
    </div>
  );
};

export default RightPanel;
