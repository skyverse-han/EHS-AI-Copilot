import React from 'react';
import ArticleList from './ArticleList';

const CenterPanel: React.FC = () => {
  return (
    <div className="h-full bg-bg-dark flex flex-col">
      {/* 条款列表内容 */}
      <div className="flex-1 overflow-hidden">
        <ArticleList />
      </div>
    </div>
  );
};

export default CenterPanel;
