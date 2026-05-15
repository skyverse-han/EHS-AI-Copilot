import React from 'react';

interface ErrorViewProps {
  error: string;
}

export const ErrorView: React.FC<ErrorViewProps> = ({ error }) => {
  return (
    <div className="bg-danger/10 border border-danger/20 rounded-xl p-3 mb-3 text-xs text-danger">
      推理失败：{error}
    </div>
  );
};
