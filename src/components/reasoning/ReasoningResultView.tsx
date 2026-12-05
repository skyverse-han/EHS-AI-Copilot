import { translate } from '@/i18n/translate';
import React from 'react';
import type { GroundedReasoningResult } from '../../contracts/grounding';
import { ReasoningControls } from './ReasoningControls';

interface ReasoningResultViewProps {
  result: GroundedReasoningResult;
  onAdopt: () => void;
  onReReason: () => void;
  onSkip: () => void;
  actionBusy?: boolean;
}

function sourceLocation(anchor?: GroundedReasoningResult['citations'][number]['sourceAnchor']): string {
  if (!anchor) return '';
  if (anchor.kind === 'pdf') return `PDF 第 ${anchor.pageStart}${anchor.pageEnd !== anchor.pageStart ? `–${anchor.pageEnd}` : ''} 页`;
  return `DOCX 第 ${anchor.paragraphStart}${anchor.paragraphEnd !== anchor.paragraphStart ? `–${anchor.paragraphEnd}` : ''} 段`;
}

export const ReasoningResultView: React.FC<ReasoningResultViewProps> = ({ result, onAdopt, onReReason, onSkip, actionBusy = false }) => {
  const canAdopt = result.conclusion !== null
    && result.citations.length > 0
    && result.evidence.some(item => item.note.trim().length > 0)
    && result.userAction === null;

  return (
    <div className="space-y-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-text-secondary">{translate("AI 候选建议：")}</span>
        <strong className={result.conclusion === true ? 'text-success' : result.conclusion === false ? 'text-danger' : 'text-warning'}>
          {result.conclusion === true ? translate('建议合规') : result.conclusion === false ? translate('建议不合规') : translate('信息不足，待人工复核')}
        </strong>
        <span className="rounded bg-warning/10 px-2 py-0.5 text-xs text-warning">{translate("建议不等于最终评价")}</span>
        {result.userAction && <span className="text-xs text-text-muted">{translate("（记录状态：")}{result.userAction}）</span>}
      </div>
      <p className="text-xs text-text-muted">
        {result.modelUsed === 'api' ? `API ${result.modelId}` : translate('离线关键词检索')}；
        文本检索相关度 {result.textRetrievalScore}% 只帮助查找相似条款，不代表合规概率。
      </p>

      {result.citations.length > 0 && <section>
        <h5 className="mb-1 text-xs font-semibold text-text-secondary">{translate("法规引用快照")}</h5>
        <ul className="space-y-1.5">
          {result.citations.map(citation => <li key={citation.articleId} className="rounded-lg border border-border p-2 text-xs">
            <div className="font-medium text-text-primary">
              《{citation.regulationName}》{citation.articleNumber}{citation.title ? ` · ${citation.title}` : ''}
              {sourceLocation(citation.sourceAnchor) && <span className="ml-1 text-text-muted">({sourceLocation(citation.sourceAnchor)})</span>}
            </div>
            <div className="mt-1 text-text-secondary">{translate("来源 ID:")} {citation.articleId} {translate("· 内容 SHA-256:")} {citation.contentHash}</div>
            <p className="mt-1 whitespace-pre-wrap text-text-muted">{citation.content}</p>
          </li>)}
        </ul>
      </section>}

      {result.evidence.length > 0 && <section>
        <h5 className="mb-1 text-xs font-semibold text-text-secondary">{translate("目标条款证据元数据和人工备注")}</h5>
        <p className="mb-1 text-xs text-text-muted">{translate("系统没有读取附件正文；附件存在本身不证明要求已落实。")}</p>
        <ul className="space-y-1.5">
          {result.evidence.map(item => <li key={item.id} className="rounded-lg border border-border p-2 text-xs">
            <div className="font-medium text-text-primary">{item.fileName} · {item.byteSize} {translate("字节")}</div>
            <div className="break-all text-text-muted">Evidence ID: {item.id} · SHA-256: {item.sha256}</div>
            <div className="mt-1 text-text-secondary">{translate("人工备注：")}{item.note.trim() || translate('未填写')}</div>
          </li>)}
        </ul>
      </section>}

      {result.logicChain.length > 0 && <section>
        <h5 className="mb-1 text-xs font-semibold text-text-secondary">{translate("建议依据")}</h5>
        <ol className="list-inside list-decimal space-y-1 text-xs text-text-secondary">
          {result.logicChain.map((step, index) => <li key={index}>{step}</li>)}
        </ol>
      </section>}
      {result.missingInformation.length > 0 && <section className="rounded-lg border border-warning/20 bg-warning/10 p-2">
        <h5 className="mb-1 text-xs font-semibold text-warning">{translate("仍缺少的信息")}</h5>
        <ul className="list-inside list-disc space-y-1 text-xs text-text-secondary">
          {result.missingInformation.map((item, index) => <li key={index}>{item}</li>)}
        </ul>
      </section>}
      {result.recommendedActions.length > 0 && <section>
        <h5 className="mb-1 text-xs font-semibold text-text-secondary">{translate("可供人工参考的措施")}</h5>
        <ul className="list-inside list-disc space-y-1 text-xs text-text-secondary">
          {result.recommendedActions.map((item, index) => <li key={index}>{item}</li>)}
        </ul>
      </section>}
      <ReasoningControls onAdopt={onAdopt} onReReason={onReReason} onSkip={onSkip} canAdopt={canAdopt} actionTaken={result.userAction !== null} actionBusy={actionBusy} />
    </div>
  );
};
