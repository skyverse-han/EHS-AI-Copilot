import { translate } from '@/i18n/translate';
import React from 'react';

export const EmptyState: React.FC = () => {
  return (
    <p className="text-xs text-text-muted">{translate("生成一份带法规引用和企业证据来源的候选建议；最终评价需要人工确认。")}</p>
  );
};
