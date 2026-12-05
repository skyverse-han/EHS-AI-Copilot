import { chapterLabel, translate } from '@/i18n/translate';
import { RegulationScopeDetails } from '../RegulationScopeDialog';
import React, { useMemo } from 'react';
import { useSafetyTrainingStore } from '../../store/safetyTrainingStore';
import { Stage1Output, Stage2Output, Stage3Output, Stage4Output, Stage5Outputs } from '../../types';

const AUDIENCE_LABELS: Record<string, string> = {
  new_employee: '新员工',
  operator: '操作工',
  manager: '管理层',
};

const SafetyTrainingRightPanel: React.FC = () => {
  const currentJob = useSafetyTrainingStore(s => s.currentJob);

  // 确定当前应展示哪个阶段的详情
  const activeStage = useMemo(() => {
    if (!currentJob) return 0;
    return currentJob.stage;
  }, [currentJob]);

  if (!currentJob) {
    return (
      <div className="h-full bg-bg-medium flex flex-col select-none">
        <div className="p-4 border-b border-border flex-shrink-0">
          <h2 className="text-sm font-semibold text-text-heading">{translate("内容预览")}</h2>
        </div>
        <div className="flex-1 flex items-center justify-center">
          <div className="text-center text-text-muted px-6">
            <svg className="w-12 h-12 mx-auto mb-3 opacity-30" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.2">
              <path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><polyline points="14,2 14,8 20,8"/>
            </svg>
            <p className="text-sm mb-1">{translate("选择或创建任务")}</p>
            <p className="text-xs">{translate("在左侧面板选择已有任务，")}<br/>{translate("或创建新的培训任务")}</p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full bg-bg-medium flex flex-col select-none">
      {/* 头部 */}
      <div className="p-4 border-b border-border flex-shrink-0">
        <h2 className="text-sm font-semibold text-text-heading">{translate("内容预览")}</h2>
        <p className="text-[11px] text-text-muted mt-1 truncate">{currentJob.input.topic}</p>
      </div>

      {/* 内容区域 */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {/* 阶段 1 输出 */}
        {currentJob.stage1Output && activeStage >= 1 && (
          <Stage1Preview output={currentJob.stage1Output} />
        )}

        {/* 阶段 2 输出 */}
        {currentJob.stage2Output && activeStage >= 2 && (
          <Stage2Preview output={currentJob.stage2Output} />
        )}

        {/* 阶段 3 输出 */}
        {currentJob.stage3Output && activeStage >= 3 && (
          <Stage3Preview output={currentJob.stage3Output} />
        )}

        {/* 阶段 4 输出 */}
        {currentJob.stage4Output && activeStage >= 4 && (
          <Stage4Preview output={currentJob.stage4Output} />
        )}

        {/* 阶段 5 输出 */}
        {currentJob.stage5Outputs && activeStage >= 5 && (
          <Stage5Preview outputs={currentJob.stage5Outputs} />
        )}
      </div>
    </div>
  );
};

// ==================== 阶段预览组件 ====================

const SectionCard: React.FC<{ title: string; icon: string; children: React.ReactNode }> = ({ title, icon, children }) => (
  <div className="motion-content bg-bg-card rounded-xl border border-border overflow-hidden">
    <div className="px-3 py-2 bg-bg-darkest/50 border-b border-border flex items-center gap-2">
      <span className="text-sm">{icon}</span>
      <span className="text-xs font-medium text-text-heading">{title}</span>
    </div>
    <div className="p-3">{children}</div>
  </div>
);

const Stage1Preview: React.FC<{ output: Stage1Output }> = ({ output }) => (
  <SectionCard title={translate("需求解析")} icon="🎯">
    <div className="space-y-3">
      <div>
        <p className="text-[10px] text-text-muted mb-1.5 font-medium">{translate("学习目标")}</p>
        <ul className="space-y-1">
          {output.objectives.map((obj, i) => (
            <li key={i} className="text-[11px] text-text-primary flex items-start gap-1.5">
              <span className="text-accent-blue mt-0.5">•</span>
              <span>{obj}</span>
            </li>
          ))}
        </ul>
      </div>
      <div>
        <p className="text-[10px] text-text-muted mb-1.5 font-medium">{translate("核心知识点")}</p>
        <div className="flex flex-wrap gap-1">
          {output.knowledgePoints.map((kp, i) => (
            <span key={i} className="px-2 py-0.5 text-[10px] bg-accent-primary/10 text-accent-primary rounded-full">{kp}</span>
          ))}
        </div>
      </div>
      <div>
        <p className="text-[10px] text-text-muted mb-1.5 font-medium">{translate("搜索关键词")}</p>
        <div className="flex flex-wrap gap-1">
          {output.searchKeywords.map((kw, i) => (
            <span key={i} className="px-2 py-0.5 text-[10px] bg-bg-hover text-text-secondary rounded-full">{kw}</span>
          ))}
        </div>
      </div>
    </div>
  </SectionCard>
);

const Stage2Preview: React.FC<{ output: Stage2Output }> = ({ output }) => (
  <SectionCard title={translate("本地资料")} icon="📚">
    <div className="space-y-3">
      {output.regulationScope && <RegulationScopeDetails scope={output.regulationScope} />}
      {output.regulations.length > 0 && (
        <div>
          <p className="text-[10px] text-text-muted mb-1.5 font-medium">{translate("相关法规")}</p>
          {output.regulations.map((reg, i) => (
            <div key={i} className="text-[11px] mb-1.5 p-2 bg-bg-dark rounded-lg">
              <p className="text-accent-blue font-medium">{reg.name}</p>
              <p className="text-text-muted mt-0.5">{reg.article} — {reg.summary}</p>
            </div>
          ))}
        </div>
      )}
      {output.accidentCases.length > 0 && (
        <div>
          <p className="text-[10px] text-text-muted mb-1.5 font-medium">{translate("事故案例")}</p>
          {output.accidentCases.map((ac, i) => (
            <div key={i} className="text-[11px] mb-1.5 p-2 bg-bg-dark rounded-lg">
              <p className="text-danger font-medium">{ac.title}</p>
              <p className="text-text-muted mt-0.5">{ac.summary}</p>
              <p className="text-warning mt-0.5 text-[10px]">{translate("教训：")}{ac.lesson}</p>
            </div>
          ))}
        </div>
      )}
      {output.standards.length > 0 && (
        <div>
          <p className="text-[10px] text-text-muted mb-1.5 font-medium">{translate("行业标准")}</p>
          {output.standards.map((std, i) => (
            <div key={i} className="text-[11px] mb-1 p-2 bg-bg-dark rounded-lg">
              <p className="text-text-primary font-medium">{std.name}</p>
              <p className="text-text-muted mt-0.5">{std.keyPoint}</p>
            </div>
          ))}
        </div>
      )}
    </div>
  </SectionCard>
);

const Stage3Preview: React.FC<{ output: Stage3Output }> = ({ output }) => (
  <SectionCard title={translate("培训大纲")} icon="📋">
    <div className="space-y-2">
      {output.outline.chapters.map((ch, i) => (
        <div key={i} className="p-2 bg-bg-dark rounded-lg">
          <div className="flex items-center justify-between">
            <p className="text-[11px] text-text-primary font-medium">{chapterLabel(i, ch.title)}</p>
            <span className="text-[10px] text-text-muted">{ch.duration}{translate("分钟")}</span>
          </div>
          <ul className="mt-1 space-y-0.5">
            {ch.keyPoints.slice(0, 3).map((kp, j) => (
              <li key={j} className="text-[10px] text-text-muted flex items-start gap-1">
                <span className="text-accent-purple">·</span> {kp}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  </SectionCard>
);

const Stage4Preview: React.FC<{ output: Stage4Output }> = ({ output }) => (
  <SectionCard title={translate("内容生成")} icon="📝">
    <div className="space-y-2">
      {output.chapters.map((ch, i) => {
        return (
          <div key={i} className="p-2 bg-bg-dark rounded-lg">
            <div className="flex items-center justify-between">
              <p className="text-[11px] text-text-primary font-medium">{chapterLabel(i)}</p>
              <span className="text-[10px] text-text-muted">{ch.slides.length} {translate("页")}</span>
            </div>
            <p className="text-[10px] text-accent-purple mt-1">📌 {ch.keyMessage}</p>
          </div>
        );
      })}
    </div>
  </SectionCard>
);

const Stage5Preview: React.FC<{ outputs: Stage5Outputs }> = ({ outputs }) => (
  <SectionCard title={translate("导出文件")} icon="📦">
    <div className="space-y-2">
      {outputs.packagePath && (
        <div className="p-2 bg-bg-dark rounded-lg">
          <p className="text-[11px] text-text-primary">{translate("培训包：课件、讲稿和题库")}</p>
          <p className="text-[10px] text-text-muted break-all">{outputs.packagePath}</p>
        </div>
      )}
      {outputs.htmlPath && (
        <div className="flex items-center gap-2 p-2 bg-bg-dark rounded-lg">
          <span className="text-sm">🌐</span>
          <div className="flex-1 min-w-0">
            <p className="text-[11px] text-text-primary">{translate("HTML 演示版")}</p>
            <p className="text-[10px] text-text-muted truncate">{outputs.htmlPath}</p>
          </div>
        </div>
      )}
      {outputs.quizPath && (
        <div className="flex items-center gap-2 p-2 bg-bg-dark rounded-lg">
          <span className="text-sm">📝</span>
          <div className="flex-1 min-w-0">
            <p className="text-[11px] text-text-primary">{translate("考题库")}</p>
            <p className="text-[10px] text-text-muted truncate">{outputs.quizPath}</p>
          </div>
        </div>
      )}
      {outputs.pptxPath && (
        <div className="flex items-center gap-2 p-2 bg-bg-dark rounded-lg">
          <span className="text-sm">📊</span>
          <div className="flex-1 min-w-0">
            <p className="text-[11px] text-text-primary">{translate("PPT 文件")}</p>
            <p className="text-[10px] text-text-muted truncate">{outputs.pptxPath}</p>
          </div>
        </div>
      )}
      {outputs.scriptPath && (
        <div className="flex items-center gap-2 p-2 bg-bg-dark rounded-lg">
          <span className="text-sm">🎙️</span>
          <div className="flex-1 min-w-0">
            <p className="text-[11px] text-text-primary">{translate("配音脚本")}</p>
            <p className="text-[10px] text-text-muted truncate">{outputs.scriptPath}</p>
          </div>
        </div>
      )}
    </div>
  </SectionCard>
);

export default SafetyTrainingRightPanel;
