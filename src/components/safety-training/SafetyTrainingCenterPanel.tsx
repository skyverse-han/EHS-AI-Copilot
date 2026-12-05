import { chapterLabel, translate, translateValue } from '@/i18n/translate';
import { useRegulationScopeRequest, RegulationScopeDetails } from '../RegulationScopeDialog';
import { captureCompanySession, isCompanySessionCurrent } from '../../renderer/api/companySession';
import React, { useState } from 'react';
import { nextTrainingStage, useSafetyTrainingStore } from '../../store/safetyTrainingStore';
import { TrainingJobInput, TrainingAudience, TrainingDuration, Stage3Output, OutlineChapter } from '../../types';
import { toast } from '../ui/Toast';
import { useBusinessOperation } from '../ui/useBusinessOperation';

// ==================== 常量 ====================

const HOT_TOPICS = [
  '新员工入职安全培训', '消防安全与应急疏散', '高处作业安全', '受限空间作业',
  '危险化学品管理', '电气安全与触电急救', '个人防护用品使用', '事故报告与应急处置',
  '有限空间作业安全', '起重作业安全', '焊接与切割安全', '临时用电安全',
  '噪声危害与防护', '粉尘危害与防控', '职业健康检查制度', '安全生产法律法规',
  '化学品泄漏应急处置', 'GHS标签与SDS解读', '防爆安全知识', '心理健康与压力管理',
];

const AUDIENCE_OPTIONS: { value: TrainingAudience; label: string; desc: string }[] = [
  { value: 'new_employee', label: '新员工', desc: '基础法规、安全文化、岗前风险' },
  { value: 'operator', label: '操作工', desc: '岗位危险源、操作规程、防护用品' },
  { value: 'manager', label: '管理层', desc: '法律责任、标准化体系、绩效管理' },
];

const DURATION_OPTIONS: { value: TrainingDuration; label: string }[] = [
  { value: 30, label: '30 分钟' },
  { value: 60, label: '1 小时' },
  { value: 120, label: '2 小时' },
  { value: 240, label: '半天（4小时）' },
];

// ==================== 主组件 ====================

const SafetyTrainingCenterPanel: React.FC = () => {
  const job = useSafetyTrainingStore(s => s.currentJob);
  const draftRevision = useSafetyTrainingStore(s => s.draftRevision);
  const operation = useBusinessOperation(() => useSafetyTrainingStore.getState().currentJob?.id === job?.id);
  return <TrainingContent key={job ? job.id + ':' + (job.outlineRevision ?? 0) : 'draft:' + draftRevision} run={operation.run} />;
};

const TrainingContent: React.FC<{ run: ReturnType<typeof useBusinessOperation>['run'] }> = ({ run }) => {
  const currentJob = useSafetyTrainingStore(s => s.currentJob);
  const activeChapter = useSafetyTrainingStore(s => s.activeChapter);
  const isLoading = useSafetyTrainingStore(s => s.isLoading);
  const error = useSafetyTrainingStore(s => s.error);
  const prefill = useSafetyTrainingStore(s => s.prefill);
  const createJob = useSafetyTrainingStore(s => s.createJob);
  const updateStage3Output = useSafetyTrainingStore(s => s.updateStage3Output);
  const runStage = useSafetyTrainingStore(s => s.runStage);

  const { requestScope, dialog } = useRegulationScopeRequest();

  // 表单状态
  const [topic, setTopic] = useState(prefill?.topic || '');
  const [audience, setAudience] = useState<TrainingAudience>(prefill?.audience || 'operator');
  const [duration, setDuration] = useState<TrainingDuration>(prefill?.duration || 60);
  const [industry, setIndustry] = useState(prefill?.industry || '');
  const [emphasis, setEmphasis] = useState(prefill?.emphasis || '');
  const [audienceCount, setAudienceCount] = useState<number>(prefill?.audienceCount || 0);

  // 大纲编辑状态
  const [editingOutline, setEditingOutline] = useState<Stage3Output | null>(null);
  const [editingChapterIdx, setEditingChapterIdx] = useState<number | null>(null);

  // 如果有当前任务，显示 Workflow 进度
  if (currentJob) {
    const nextStage = nextTrainingStage(currentJob);
    const canProceed = !isLoading && editingChapterIdx === null && !editingOutline && !currentJob.stage5Outputs;
    const failed = currentJob.status === 'failed';
    const completedStages = currentJob.stage - (currentJob.status === 'completed' ? 0 : 1);
    const nextLabel = [
      translate('开始生成培训材料'), translate('继续阶段 2：本地资料'), translate('继续阶段 3：大纲生成'),
      currentJob.stage === 4 ? translate('继续生成剩余章节') : translate('继续阶段 4：内容生成'), translate('导出培训包'),
    ][nextStage - 1];
    const canEditOutline = !isLoading && currentJob.status !== 'running';
    return (
      <div className="motion-content h-full min-h-0 overflow-y-auto bg-bg-dark flex flex-col">
        {dialog}
        {/* 任务头部 */}
        <div className="p-5 border-b border-border bg-bg-card/50 backdrop-blur-sm flex-shrink-0">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 className="text-lg font-semibold text-text-heading">{currentJob.input.topic}</h2>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-1 text-xs text-text-secondary">
                <span>{AUDIENCE_OPTIONS.find(a => a.value === currentJob.input.audience)?.label}</span>
                <span>{currentJob.input.duration} {translate("分钟")}</span>
                {currentJob.input.industry && <span>{currentJob.input.industry}</span>}
              </div>
              {currentJob.sourceSnapshot && (
                <p className="text-xs text-text-secondary mt-2">
                  {currentJob.sourceSnapshot.kind === 'risk' ? translate('风险条目') : translate('整改工单')} · {currentJob.sourceSnapshot.title}
                </p>
              )}
              {!currentJob.sourceSnapshot && currentJob.sourceRiskItemId && (
                <p className="text-xs text-text-secondary mt-2">{translate("关联风险条目 #")}{currentJob.sourceRiskItemId}</p>
              )}
            </div>
            <button
              onClick={() => useSafetyTrainingStore.getState().setPrefill()}
              disabled={isLoading}
              className="px-3 py-1.5 text-xs bg-bg-card border border-border text-text-secondary rounded-lg hover:bg-bg-hover motion-control"
            >
              {translate("返回")}
            </button>
          </div>

          {/* 进度条 */}
          <p className="mt-4 text-xs text-text-secondary">{translate("已完成")} <span key={completedStages} className="motion-feedback motion-number inline-block">{completedStages}</span> {translate("/ 5 个阶段")}</p>
          <div role="list" aria-label={translate("培训阶段")} className="mt-2 grid grid-cols-5 items-start gap-2">
            {[1, 2, 3, 4, 5].map(stage => {
              const stageNames = [translate('需求解析'), translate('本地资料'), translate('大纲生成'), translate('内容生成'), translate('导出输出')];
              const isDone = currentJob.stage > stage || (currentJob.stage === stage && currentJob.status === 'completed');
              const isCurrent = currentJob.stage === stage && currentJob.status !== 'completed';
              const isFailed = currentJob.stage === stage && currentJob.status === 'failed';
              return (
                <div key={stage} role="listitem" aria-current={isCurrent ? 'step' : undefined} className="min-w-0">
                  <div aria-hidden="true" className="h-1.5 overflow-hidden rounded-full bg-bg-hover">
                    <div className={`motion-meter h-full rounded-full ${isDone ? 'bg-success' : isFailed ? 'bg-danger' : 'bg-accent-blue'}`}
                      style={{ transform: `scaleX(${isDone || isFailed ? 1 : isCurrent ? 0.55 : 0})` }} />
                  </div>
                  <p className={`text-[10px] mt-1 ${
                    isDone ? 'text-success' :
                    isCurrent && !isFailed ? 'text-accent-blue' :
                    isFailed ? 'text-danger' : 'text-text-muted'
                  }`}>{stageNames[stage - 1]}<span className="sr-only"> · {isDone ? translate('完成') : isFailed ? translate('失败') : isCurrent ? translate('当前阶段') : translate('待执行')}</span></p>
                </div>
              );
            })}
          </div>
        </div>

        {/* 内容区域 */}
        <div className="flex-1 shrink-0 p-4 sm:p-5">
          {/* 错误信息 */}
          {(error || (failed && currentJob.errorMessage)) && (
            <p role="alert" className="motion-feedback mb-4 p-3 bg-danger/10 border border-danger/30 rounded-lg text-xs text-danger">
              {error || currentJob.errorMessage}
            </p>
          )}

          {/* 阶段 1：需求解析 */}
          {currentJob.stage >= 1 && !currentJob.stage1Output && currentJob.status === 'running' && currentJob.stage === 1 && (
            <StageLoading text={translate('正在解析培训需求...')} />
          )}
          {currentJob.stage1Output && (
            <div className="motion-content mb-4">
              <StageHeader title={translate("阶段 1：需求解析")} status="done" />
              <div className="mt-2 p-3 bg-bg-card rounded-lg border border-border">
                <p className="text-[11px] text-text-muted mb-2">{translate("已生成")} {currentJob.stage1Output.objectives.length} {translate("个学习目标 /")} {currentJob.stage1Output.knowledgePoints.length} {translate("个知识点 /")} {currentJob.stage1Output.searchKeywords.length} {translate("个关键词")}</p>
              </div>

            </div>
          )}

          {/* 阶段 2：本地资料 */}
          {currentJob.stage >= 2 && !currentJob.stage2Output && currentJob.status === 'running' && currentJob.stage === 2 && (
            <StageLoading text={translate('正在查找本企业法规条款…')} />
          )}
          {currentJob.stage2Output && (
            <div className="motion-content mb-4">
              <StageHeader title={translate("阶段 2：本地资料")} status="done" />
              {currentJob.stage2Output.regulationScope && <RegulationScopeDetails scope={currentJob.stage2Output.regulationScope} />}
              <div className="mt-2 p-3 bg-bg-card rounded-lg border border-border">
                <p className="text-[11px] text-text-muted">
                  {currentJob.stage2Output.regulations.some(item => item.articleId && item.contentHash)
                    ? translate(`找到 ${currentJob.stage2Output.regulations.filter(item => item.articleId && item.contentHash).length} 条本地法规`)
                    : currentJob.stage2Output.regulations.length || currentJob.stage2Output.accidentCases.length || currentJob.stage2Output.standards.length
                      ? translate('历史生成资料，未经本地法规核验')
                      : translate('未找到相关本地法规条款')}
                </p>
              </div>

            </div>
          )}

          {/* 阶段 3：大纲生成 */}
          {currentJob.stage >= 3 && !currentJob.stage3Output && currentJob.status === 'running' && currentJob.stage === 3 && (
            <StageLoading text={translate('正在生成培训大纲...')} />
          )}
          {currentJob.stage3Output && (
            <div className="motion-content mb-4">
              <StageHeader title={translate("阶段 3：培训大纲")} status="done" />
              <div className="mt-2 space-y-2">
                {(editingOutline || currentJob.stage3Output).outline.chapters.map((ch, i) => (
                  <div key={i} className="p-3 bg-bg-card rounded-lg border border-border">
                    {editingChapterIdx === i ? (
                      <ChapterEditor
                        chapter={ch}
                        onSave={(updated) => {
                          const chapters = (editingOutline || currentJob.stage3Output).outline.chapters;
                          setEditingOutline({ outline: { chapters: chapters.map((chapter, index) => index === i ? updated : chapter) } });
                          setEditingChapterIdx(null);
                        }}
                        onCancel={() => setEditingChapterIdx(null)}
                      />
                    ) : (
                      <button
                        type="button" disabled={!canEditOutline}
                        className="motion-control block w-[calc(100%+1.5rem)] text-left enabled:hover:bg-bg-hover/30 -m-3 p-3 rounded-lg"
                        onClick={() => setEditingChapterIdx(i)}
                      >
                        <div className="flex items-center justify-between">
                          <p className="text-xs font-medium text-text-primary">{chapterLabel(i, ch.title)}</p>
                          <span className="text-[10px] text-text-muted">{ch.duration}{translate("分钟")}</span>
                        </div>
                        <p className="text-[10px] text-text-muted mt-1">{translate("要点：")}{ch.keyPoints.join('、')}</p>
                        <p className="text-[10px] text-accent-purple mt-0.5">{translate("互动：")}{ch.interaction}</p>
                      </button>
                    )}
                  </div>
                ))}
              </div>
              {editingOutline && editingChapterIdx === null && (
                <div className="mt-3 space-y-2">
                  {(currentJob.stage4Output || Object.keys(currentJob.chapterCheckpoints ?? {}).length > 0) && (
                    <p className="text-xs text-text-secondary">{translate("修改大纲后需重新生成章节和培训包。")}</p>
                  )}
                  <div className="flex gap-2">
                    <button
                      disabled={isLoading}
                      onClick={() => run(async isCurrent => {
                        if (await updateStage3Output(currentJob.id, editingOutline) && isCurrent()) {
                          toast(translate('培训大纲已保存'), 'success');
                          setEditingOutline(null);
                        }
                      })}
                      className="px-3 py-1.5 text-xs bg-accent-purple/20 text-accent-purple rounded-lg hover:bg-accent-purple/30 motion-control"
                    >
                      {translate("保存修改")}
                    </button>
                    <button disabled={isLoading} onClick={() => setEditingOutline(null)} className="text-xs text-text-secondary">
                      {translate("放弃修改")}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* 阶段 4：内容生成 */}
          {currentJob.stage === 4 && !currentJob.stage4Output && (
            <div className="motion-content mb-4">
              <StageHeader title={translate("阶段 4：内容生成")} status={failed ? "failed" : currentJob.status === "running" ? "running" : "pending"} />
              <div className="mt-2 space-y-2">
                {currentJob.stage3Output?.outline.chapters.map((ch, i) => {
                  const saved = currentJob.chapterCheckpoints?.[i];
                  const status = saved ? 'done' : activeChapter?.index === i ? activeChapter.status : undefined;
                  return (
                    <div key={i} className="flex items-center gap-2 p-2 bg-bg-card rounded-lg border border-border">
                      <span className={`w-2 h-2 rounded-full ${
                        status === 'done' ? 'bg-success' :
                        status === 'generating' ? 'bg-accent-blue motion-safe:animate-pulse' :
                        status === 'failed' ? 'bg-danger' : 'bg-bg-hover'
                      }`} />
                      <span className="text-[11px] text-text-primary flex-1">{chapterLabel(i, ch.title)}</span>
                      <span className="text-[10px] text-text-muted">
                        {status === 'done' ? translate('已保存') :
                         status === 'generating' ? translate('生成中...') :
                         status === 'failed' ? translate('失败') : translate('待生成')}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
          {currentJob.stage4Output && (
            <div className="motion-content mb-4">
              <StageHeader title={translate("阶段 4：内容生成")} status="done" />
              <div className="mt-2 p-3 bg-bg-card rounded-lg border border-border">
                <p className="text-[11px] text-text-muted">
                  已生成 {currentJob.stage4Output.chapters.length} 个章节内容
                </p>
              </div>

            </div>
          )}

          {/* 阶段 5：导出 */}
          {currentJob.stage >= 5 && currentJob.status === 'running' && currentJob.stage === 5 && (
            <StageLoading text={translate('正在生成题库与培训包…')} />
          )}
          {currentJob.stage5Outputs && (
            <div className="motion-content mb-4">
              <StageHeader title={translate("阶段 5：导出完成")} status="done" />
              <div role="status" className="motion-feedback mt-2 p-3 bg-success/10 border border-success/30 rounded-lg">
                <p className="text-xs text-success font-medium">{translate("🎉 培训材料生成完成！")}</p>
                <p className="text-[11px] text-text-muted mt-1 break-all">{currentJob.stage5Outputs.packagePath || translate('文件已保存到指定位置')}</p>
              </div>
            </div>
          )}
          {canProceed && (
            <ContinueButton
              onClick={() => {
                if (nextStage === 5) {
                  void run(async isCurrent => {
                    await runStage(currentJob.id, 5);
                    const path = useSafetyTrainingStore.getState().currentJob?.stage5Outputs?.packagePath;
                    if (path && isCurrent()) toast(translate(`已导出：${path}`), 'success');
                  });
                  return;
                }
                if (nextStage !== 2) { void runStage(currentJob.id, nextStage); return; }
                const session = captureCompanySession();
                const jobId = currentJob.id;
                requestScope({ title: translate('收集培训本地资料'), onConfirm: scope => {
                  if (isCompanySessionCurrent(session) && useSafetyTrainingStore.getState().currentJob?.id === jobId)
                    void runStage(jobId, 2, scope);
                } });
              }}
              label={failed && nextStage !== 5 ? translate('重试阶段 ') + nextStage : nextLabel}
            />
          )}
        </div>
      </div>
    );
  }

  // 显示输入表单
  const handleSubmit = async () => {
    if (!topic.trim()) return;
    const input: TrainingJobInput = {
      topic: topic.trim(),
      audience,
      duration,
      industry: industry.trim() || undefined,
      emphasis: emphasis.trim() || undefined,
      audienceCount: audienceCount > 0 ? audienceCount : undefined,
    };
    await createJob(input);
  };

  return (
    <div className="motion-content h-full min-h-0 overflow-y-auto bg-bg-dark flex flex-col">
      {/* 头部 */}
      <div className="p-5 border-b border-border bg-bg-card/50 backdrop-blur-sm flex-shrink-0">
        <h2 className="text-lg font-semibold text-text-heading">{translate("安全培训内容生成器")}</h2>
        <p className="text-xs text-text-secondary mt-1">{translate("输入培训需求，AI 自动生成定制化培训材料")}</p>
      </div>

      {/* 表单 */}
      <div className="flex-1 shrink-0 p-4 sm:p-5 [container-type:inline-size]">
        <div className="max-w-2xl mx-auto space-y-6">
          {prefill && (
            <p className="text-xs text-text-secondary">
              从{prefill.source.kind === 'risk' ? translate('风险条目') : translate('整改工单')}{translate("发起 ·")} {prefill.topic}
            </p>
          )}
          {/* 培训主题 */}
          <div>
            <label className="block text-xs font-medium text-text-heading mb-2">{translate("培训主题")} <span className="text-danger">*</span></label>
            <input
              type="text"
              value={translateValue(topic)}
              onChange={e => setTopic(e.target.value)}
              placeholder={translate("例如：受限空间作业安全")}
              className="w-full px-3 py-2 bg-bg-card border border-border rounded-lg text-sm text-text-primary placeholder-text-muted focus:outline-none focus:border-accent-primary/50"
            />
            <div className="mt-2 flex flex-wrap gap-1.5">
              {HOT_TOPICS.slice(0, 10).map(t => (
                <button
                  key={t}
                  aria-pressed={topic === t}
                  onClick={() => setTopic(t)}
                  className={`min-h-8 px-2 py-0.5 text-[10px] rounded-full border motion-control ${
                    topic === t
                      ? 'bg-accent-primary/20 border-accent-primary text-accent-primary'
                      : 'border-border text-text-muted hover:text-text-secondary hover:border-accent-primary/30'
                  }`}
                ><span className="block max-w-full break-words text-left leading-snug">{translate(t)}</span></button>
              ))}
            </div>
          </div>

          {/* 受众类型 */}
          <div>
            <label className="block text-xs font-medium text-text-heading mb-2">{translate("受众类型")} <span className="text-danger">*</span></label>
            <div className="grid gap-2 [@container(min-width:23rem)]:grid-cols-3">
              {AUDIENCE_OPTIONS.map(opt => (
                <button
                  key={opt.value}
                  aria-pressed={audience === opt.value}
                  onClick={() => setAudience(opt.value)}
                  className={`p-3 rounded-lg border text-left motion-control ${
                    audience === opt.value
                      ? 'bg-accent-primary/10 border-accent-primary'
                      : 'bg-bg-card border-border hover:border-accent-primary/30'
                  }`}
                >
                  <p className={`break-words text-xs font-medium leading-snug ${audience === opt.value ? 'text-accent-primary' : 'text-text-heading'}`}>{translate(opt.label)}</p>
                  <p className="mt-0.5 break-words text-[10px] leading-snug text-text-muted">{translate(opt.desc)}</p>
                </button>
              ))}
            </div>
          </div>

          {/* 培训时长 */}
          <div>
            <label className="block text-xs font-medium text-text-heading mb-2">{translate("培训时长")} <span className="text-danger">*</span></label>
            <div className="grid grid-cols-2 gap-2 [@container(min-width:25rem)]:grid-cols-4">
              {DURATION_OPTIONS.map(opt => (
                <button
                  key={opt.value}
                  aria-pressed={duration === opt.value}
                  onClick={() => setDuration(opt.value)}
                  className={`min-h-11 whitespace-normal px-2 py-2 rounded-lg border text-xs leading-tight motion-control ${
                    duration === opt.value
                      ? 'bg-accent-primary/10 border-accent-primary text-accent-primary font-medium'
                      : 'bg-bg-card border-border text-text-secondary hover:border-accent-primary/30'
                  }`}
                >{translate(opt.label)}</button>
              ))}
            </div>
          </div>

          {/* 行业类型（可选） */}
          <div>
            <label className="block text-xs font-medium text-text-heading mb-2">{translate("行业类型")} <span className="text-text-muted text-[10px]">{translate("（可选）")}</span></label>
            <input
              type="text"
              value={industry}
              onChange={e => setIndustry(e.target.value)}
              placeholder={translate("例如：半导体制造、化工、建筑")}
              className="w-full px-3 py-2 bg-bg-card border border-border rounded-lg text-sm text-text-primary placeholder-text-muted focus:outline-none focus:border-accent-primary/50"
            />
          </div>

          {/* 特殊强调（可选） */}
          <div>
            <label className="block text-xs font-medium text-text-heading mb-2">{translate("特殊强调")} <span className="text-text-muted text-[10px]">{translate("（可选）")}</span></label>
            <textarea
              value={emphasis}
              onChange={e => setEmphasis(e.target.value)}
              placeholder={translate("例如：重点讲近期典型事故案例")}
              rows={2}
              className="w-full px-3 py-2 bg-bg-card border border-border rounded-lg text-sm text-text-primary placeholder-text-muted focus:outline-none focus:border-accent-primary/50 resize-none"
            />
          </div>

          {/* 参与人数（可选） */}
          <div>
            <label className="block text-xs font-medium text-text-heading mb-2">{translate("参与人数")} <span className="text-text-muted text-[10px]">{translate("（可选）")}</span></label>
            <input
              type="number"
              value={audienceCount || ''}
              onChange={e => setAudienceCount(parseInt(e.target.value) || 0)}
              placeholder={translate("预计参与人数")}
              className="w-full px-3 py-2 bg-bg-card border border-border rounded-lg text-sm text-text-primary placeholder-text-muted focus:outline-none focus:border-accent-primary/50"
            />
          </div>

          {/* 错误信息 */}
          {error && (
            <div role="alert" className="motion-feedback p-3 bg-danger/10 border border-danger/30 rounded-lg">
              <p className="text-xs text-danger">{error}</p>
            </div>
          )}

          {/* 提交按钮 */}
          <button
            onClick={handleSubmit}
            disabled={!topic.trim() || isLoading}
            className="w-full py-3 rounded-lg text-sm font-medium text-white motion-control disabled:opacity-50 disabled:cursor-not-allowed"
            style={{ background: topic.trim() ? 'var(--brand-gradient)' : undefined }}
          >
            {isLoading ? translate('创建中...') : translate('开始生成培训材料')}
          </button>
        </div>
      </div>
    </div>
  );
};

// ==================== 子组件 ====================

const StageHeader: React.FC<{ title: string; status: 'done' | 'running' | 'failed' | 'pending' }> = ({ title, status }) => (
  <div className="flex items-center gap-2">
    <span className={`w-2 h-2 rounded-full ${
      status === 'done' ? 'bg-success' : status === 'running' ? 'bg-accent-blue animate-pulse' : status === 'failed' ? 'bg-danger' : 'bg-bg-hover'
    }`} />
    <h3 className="text-sm font-medium text-text-heading">{title}</h3>
    {status === 'done' && <span className="text-[10px] text-success">{translate("✓ 完成")}</span>}
  </div>
);

const StageLoading: React.FC<{ text: string }> = ({ text }) => (
  <div role="status" className="motion-feedback mb-4 p-4 bg-bg-card rounded-lg border border-border">
    <div className="flex items-center gap-3">
      <div aria-hidden="true" className="w-4 h-4 border-2 border-accent-blue border-t-transparent rounded-full animate-spin" />
      <span className="text-xs text-text-secondary">{text}</span>
    </div>
  </div>
);

const ContinueButton: React.FC<{ onClick: () => void; label: string }> = ({ onClick, label }) => (
  <button
    onClick={onClick}
    className="mt-3 min-h-11 px-4 py-2 text-xs font-medium text-white rounded-lg motion-control"
    style={{ background: 'var(--brand-gradient)' }}
  >
    {label}
  </button>
);

const ChapterEditor: React.FC<{
  chapter: OutlineChapter;
  onSave: (ch: OutlineChapter) => void;
  onCancel: () => void;
}> = ({ chapter, onSave, onCancel }) => {
  const [title, setTitle] = useState(chapter.title);
  const [duration, setDuration] = useState(chapter.duration);
  const [interaction, setInteraction] = useState(chapter.interaction);

  return (
    <div className="motion-content space-y-2">
      <input
        type="text"
        aria-label={translate("章节标题")} value={title}
        onChange={e => setTitle(e.target.value)}
        className="w-full px-2 py-1 bg-bg-dark border border-border rounded text-xs text-text-primary focus:outline-none focus:border-accent-primary/50"
      />
      <div className="flex gap-2">
        <input
          type="number"
          aria-label={translate("章节时长（分钟）")} value={duration}
          onChange={e => setDuration(parseInt(e.target.value) || 0)}
          className="w-20 px-2 py-1 bg-bg-dark border border-border rounded text-xs text-text-primary focus:outline-none focus:border-accent-primary/50"
        />
        <span className="text-[10px] text-text-muted self-center">{translate("分钟")}</span>
      </div>
      <textarea
        aria-label={translate("章节互动")} value={interaction}
        onChange={e => setInteraction(e.target.value)}
        rows={2}
        className="w-full px-2 py-1 bg-bg-dark border border-border rounded text-xs text-text-primary focus:outline-none focus:border-accent-primary/50 resize-none"
      />
      <div className="flex gap-2">
        <button
          disabled={!title.trim() || duration <= 0 || !interaction.trim()}
          onClick={() => onSave({ ...chapter, title: title.trim(), duration, interaction: interaction.trim() })}
          className="px-3 py-1 text-[10px] bg-accent-primary/20 text-accent-primary rounded hover:bg-accent-primary/30 motion-control"
        >{translate("保存")}</button>
        <button
          onClick={onCancel}
          className="px-3 py-1 text-[10px] text-text-muted hover:text-text-primary motion-control"
        >{translate("取消")}</button>
      </div>
    </div>
  );
};

export default SafetyTrainingCenterPanel;
