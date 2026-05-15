# ReasoningPanel 重构计划

> **For agentic workers:** 这是一个详细的实施计划，按照步骤逐步执行即可完成重构。

**Goal:** 将 ReasoningPanel 组件从单一职责原则违反状态重构为职责清晰分离的架构，提升可维护性、可测试性和可复用性。

**架构:** 采用三层分离策略：1) ReasoningService 服务层封装业务逻辑；2) useReasoningState Hook 管理状态；3) 子组件负责 UI 渲染。通过依赖注入降低耦合度。

**Tech Stack:** React 18, TypeScript, Zustand, Electron IPC

---

## 文件结构映射

### 新建文件
- `src/services/ReasoningService.ts` - 推理服务层，封装推理执行、日志保存、结果持久化
- `src/hooks/useReasoningState.ts` - 自定义 Hook，管理推理状态和数据转换
- `src/components/reasoning/AdoptedResultView.tsx` - 已采纳状态视图组件
- `src/components/reasoning/ReasoningResultView.tsx` - 推理结果详情视图组件
- `src/components/reasoning/ReasoningControls.tsx` - 控制按钮组件
- `src/components/reasoning/ReasoningHeader.tsx` - 标题和执行按钮组件
- `src/components/reasoning/EmptyState.tsx` - 初始空状态组件
- `src/components/reasoning/ErrorView.tsx` - 错误状态组件
- `src/components/reasoning/ConfidenceBar.tsx` - 置信度进度条组件

### 修改文件
- `src/components/ReasoningPanel.tsx` - 主组件，简化为组装和协调角色

### 类型定义
- `src/types/index.ts` - 需要添加 ReasoningResult 接口定义

---

## 任务分解

### Task 1: 添加 ReasoningResult 类型定义

**Files:**
- Modify: `src/types/index.ts`

- [ ] **Step 1: 添加 ReasoningResult 接口**

```typescript
// src/types/index.ts - 在文件末尾添加

export interface ReasoningResult {
  conclusion: boolean | null;
  confidence: number;
  logicChain: string[];
  requiresManualReview: boolean;
  sourceReference?: {
    regulationName: string;
    articleNumber: string;
    similarity: number;
  };
}

export interface ReasoningServiceDependencies {
  getHistoricalArticles: () => RegulationArticle[];
  updateArticleStatus: (id: string, status: boolean | null | 'not_applicable') => Promise<void>;
  updateArticleReasoning: (id: string, data: any) => Promise<void>;
  saveReasoningLog?: (log: any) => Promise<void>;
}
```

- [ ] **Step 2: 验证类型定义无语法错误**

运行 TypeScript 编译检查：`npx tsc --noEmit`

---

### Task 2: 创建 ReasoningService 服务层

**Files:**
- Create: `src/services/ReasoningService.ts`

- [ ] **Step 1: 创建 ReasoningService 类**

```typescript
// src/services/ReasoningService.ts
import { RegulationArticle, ReasoningResult, ReasoningServiceDependencies } from '../types';

export class ReasoningService {
  constructor(private dependencies: ReasoningServiceDependencies) {}

  async performReasoning(article: RegulationArticle): Promise<ReasoningResult> {
    const { default: ReasoningEngine } = await import('../reasoning/ReasoningEngine');
    const engine = new ReasoningEngine();

    const historicalArticles = this.dependencies.getHistoricalArticles().filter(
      a => a.id !== article.id && a.isCompliant !== null && a.isCompliant !== 'not_applicable'
    );

    return await engine.performReasoning(article, historicalArticles);
  }

  async saveReasoningLog(article: RegulationArticle, result: ReasoningResult): Promise<void> {
    if (!this.dependencies.saveReasoningLog || result.conclusion === null) {
      return;
    }

    await this.dependencies.saveReasoningLog({
      id: `log-${Date.now()}`,
      timestamp: Date.now(),
      targetArticleId: article.id,
      targetArticleContent: article.content.substring(0, 200),
      modelUsed: 'local',
      matchedArticles: result.sourceReference ? [{
        articleId: '',
        regulationName: result.sourceReference.regulationName,
        articleNumber: result.sourceReference.articleNumber,
        content: '',
        similarity: result.sourceReference.similarity,
        isCompliant: result.conclusion,
      }] : [],
      conclusion: this.formatConclusion(result.conclusion),
      confidence: result.confidence,
      logicChain: result.logicChain,
      requiresManualReview: result.requiresManualReview,
      userAction: null,
    }).catch(() => {});
  }

  async adoptReasoning(articleId: string, result: ReasoningResult): Promise<void> {
    const newStatus = this.conclusionToStatus(result.conclusion);
    await this.dependencies.updateArticleStatus(articleId, newStatus);

    const reasoningData = {
      sourceArticleId: result.sourceReference ? '' : '',
      sourceRegulationName: result.sourceReference?.regulationName || '',
      sourceArticleNumber: result.sourceReference?.articleNumber || '',
      similarity: result.sourceReference?.similarity || 0,
      logicChain: Array.isArray(result.logicChain)
        ? result.logicChain.join('\n')
        : result.logicChain || '',
      confidence: result.confidence || 0,
      modelUsed: 'local' as const,
    };
    await this.dependencies.updateArticleReasoning(articleId, reasoningData);
  }

  private formatConclusion(conclusion: boolean | null): string {
    if (conclusion === true) return '合规';
    if (conclusion === false) return '不合规';
    return '待确认';
  }

  private conclusionToStatus(conclusion: boolean | null): boolean | null {
    if (conclusion === true) return true;
    if (conclusion === false) return false;
    return null;
  }
}
```

- [ ] **Step 2: 验证服务层无语法错误**

运行：`npx tsc --noEmit`

---

### Task 3: 创建 useReasoningState Hook

**Files:**
- Create: `src/hooks/useReasoningState.ts`

- [ ] **Step 1: 创建自定义 Hook**

```typescript
// src/hooks/useReasoningState.ts
import { useState, useEffect } from 'react';
import { RegulationArticle, ReasoningResult } from '../types';

export function useReasoningState(article: RegulationArticle) {
  const [reasoningResult, setReasoningResult] = useState<ReasoningResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [adopted, setAdopted] = useState(false);
  const [showDetails, setShowDetails] = useState(false);

  // 从文章数据中恢复推理结果
  useEffect(() => {
    if (article.reasoningResult) {
      setReasoningResult(transformToReasoningResult(article));
      setAdopted(true);
      setShowDetails(false);
    } else {
      setReasoningResult(null);
      setAdopted(false);
      setShowDetails(false);
    }
  }, [article.id, article.reasoningResult, article.isCompliant, article.judgmentMethod]);

  const startReasoning = () => {
    setLoading(true);
    setError(null);
    setReasoningResult(null);
    setAdopted(false);
    setShowDetails(true);
  };

  const completeReasoning = (result: ReasoningResult) => {
    setReasoningResult(result);
    setLoading(false);
  };

  const failReasoning = (errorMessage: string) => {
    setError(errorMessage);
    setLoading(false);
  };

  const adoptResult = () => {
    setAdopted(true);
    setShowDetails(false);
  };

  const skipResult = () => {
    setReasoningResult(null);
    setAdopted(false);
    setShowDetails(false);
  };

  const toggleDetails = () => {
    setShowDetails(prev => !prev);
  };

  return {
    reasoningResult,
    loading,
    error,
    adopted,
    showDetails,
    startReasoning,
    completeReasoning,
    failReasoning,
    adoptResult,
    skipResult,
    toggleDetails,
  };
}

function transformToReasoningResult(article: RegulationArticle): ReasoningResult {
  if (!article.reasoningResult) {
    throw new Error('Article has no reasoning result');
  }

  return {
    conclusion: article.isCompliant === true ? true : article.isCompliant === false ? false : null,
    confidence: article.reasoningResult.confidence || 0,
    logicChain: normalizeLogicChain(article.reasoningResult.logicChain),
    requiresManualReview: article.judgmentMethod === 'pending_review',
    sourceReference: article.reasoningResult.sourceRegulationName ? {
      regulationName: article.reasoningResult.sourceRegulationName,
      articleNumber: article.reasoningResult.sourceArticleNumber || '',
      similarity: article.reasoningResult.similarity || 0,
    } : undefined,
  };
}

function normalizeLogicChain(logicChain: string | string[] | undefined): string[] {
  if (!logicChain) return [];
  if (Array.isArray(logicChain)) return logicChain;
  return logicChain.split('\n').filter(Boolean);
}
```

- [ ] **Step 2: 验证 Hook 无语法错误**

运行：`npx tsc --noEmit`

---

### Task 4: 创建子组件目录和 ConfidenceBar

**Files:**
- Create: `src/components/reasoning/ConfidenceBar.tsx`

- [ ] **Step 1: 创建 reasoning 子目录**

```bash
mkdir -p src/components/reasoning
```

- [ ] **Step 2: 创建 ConfidenceBar 组件**

```typescript
// src/components/reasoning/ConfidenceBar.tsx
import React from 'react';

interface ConfidenceBarProps {
  value: number;
}

export const ConfidenceBar: React.FC<ConfidenceBarProps> = ({ value }) => {
  const gradient = value >= 80
    ? 'linear-gradient(90deg, #34d399, #22d3ee)'
    : value >= 50
      ? 'linear-gradient(90deg, #60a5fa, #a78bfa)'
      : 'linear-gradient(90deg, #fbbf24, #d97706)';

  return (
    <div className="flex items-center gap-2 flex-1">
      <div className="flex-1 h-1.5 bg-bg-dark rounded-full overflow-hidden max-w-[120px]">
        <div 
          className="h-full rounded-full" 
          style={{ width: `${Math.max(value, 2)}%`, background: gradient }} 
        />
      </div>
      <span className="text-xs font-medium text-text-primary">{value}%</span>
    </div>
  );
};
```

- [ ] **Step 3: 验证组件无语法错误**

运行：`npx tsc --noEmit`

---

### Task 5: 创建 AdoptedResultView 组件

**Files:**
- Create: `src/components/reasoning/AdoptedResultView.tsx`

- [ ] **Step 1: 创建已采纳状态视图**

```typescript
// src/components/reasoning/AdoptedResultView.tsx
import React from 'react';
import { ReasoningResult } from '../../types';

interface AdoptedResultViewProps {
  result: ReasoningResult;
  onViewDetails: () => void;
  onReReason: () => void;
}

export const AdoptedResultView: React.FC<AdoptedResultViewProps> = ({ 
  result, 
  onViewDetails, 
  onReReason 
}) => {
  const statusLabel = result.conclusion === true ? '合规'
    : result.conclusion === false ? '不合规' : '待确认';

  return (
    <div className="p-5">
      <div className="bg-bg-dark rounded-xl border border-border p-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm">
            <span className="text-success">✅</span>
            <span className="font-medium text-text-primary">推理结论：{statusLabel}</span>
            <span className="text-xs text-text-muted">（置信度 {result.confidence}%）</span>
          </div>
          <div className="flex gap-1.5">
            <button 
              onClick={(e) => { e.stopPropagation(); onViewDetails(); }}
              className="px-2.5 py-1 text-xs rounded-lg border border-border text-text-muted hover:text-text-primary hover:bg-bg-hover transition-colors"
            >
              查看详情
            </button>
            <button 
              onClick={(e) => { e.stopPropagation(); onReReason(); }}
              className="px-2.5 py-1 text-xs rounded-lg border border-border text-text-muted hover:text-text-primary hover:bg-bg-hover transition-colors"
            >
              🔄 重新推理
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
```

- [ ] **Step 2: 验证组件无语法错误**

运行：`npx tsc --noEmit`

---

### Task 6: 创建 ReasoningResultView 组件

**Files:**
- Create: `src/components/reasoning/ReasoningResultView.tsx`

- [ ] **Step 1: 创建推理结果详情视图**

```typescript
// src/components/reasoning/ReasoningResultView.tsx
import React from 'react';
import { ReasoningResult } from '../../types';
import { ConfidenceBar } from './ConfidenceBar';
import { ReasoningControls } from './ReasoningControls';

interface ReasoningResultViewProps {
  result: ReasoningResult;
  onAdopt: () => void;
  onReReason: () => void;
  onSkip: () => void;
}

export const ReasoningResultView: React.FC<ReasoningResultViewProps> = ({ 
  result, 
  onAdopt, 
  onReReason, 
  onSkip 
}) => {
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 text-sm">
        <span className="text-text-secondary">结论：</span>
        <span className={`font-medium ${
          result.conclusion === true ? 'text-success' :
          result.conclusion === false ? 'text-danger' : 'text-warning'
        }`}>
          {result.conclusion === true ? '✅ 合规' :
           result.conclusion === false ? '❌ 不合规' : '⚠️ 需人工复核'}
        </span>
      </div>

      <div className="flex items-center gap-2 text-sm">
        <span className="text-text-secondary">置信度：</span>
        <ConfidenceBar value={result.confidence} />
      </div>

      {result.requiresManualReview && (
        <div className="bg-warning/10 border border-warning/20 rounded-xl p-3 text-xs text-warning">
          建议人工复核此条款
        </div>
      )}

      <div className="text-sm">
        <span className="text-text-secondary">推理链路：</span>
        <ol className="mt-1.5 space-y-1 list-decimal list-inside text-xs text-text-secondary font-mono">
          {(Array.isArray(result.logicChain) ? result.logicChain : [result.logicChain]).map((step: string, i: number) => (
            <li key={i}>{step}</li>
          ))}
        </ol>
      </div>

      {result.sourceReference && (
        <div className="text-sm">
          <span className="text-text-secondary">来源条款：</span>
          <span className="ml-1" style={{ color: 'var(--accent-primary)' }}>
            《{result.sourceReference.regulationName}》{result.sourceReference.articleNumber}
          </span>
          <span className="text-text-muted ml-1">（相似度 {result.sourceReference.similarity}%）</span>
        </div>
      )}

      <ReasoningControls onAdopt={onAdopt} onReReason={onReReason} onSkip={onSkip} />
    </div>
  );
};
```

- [ ] **Step 2: 验证组件无语法错误**

运行：`npx tsc --noEmit`

---

### Task 7: 创建 ReasoningControls 组件

**Files:**
- Create: `src/components/reasoning/ReasoningControls.tsx`

- [ ] **Step 1: 创建控制按钮组件**

```typescript
// src/components/reasoning/ReasoningControls.tsx
import React from 'react';

interface ReasoningControlsProps {
  onAdopt: () => void;
  onReReason: () => void;
  onSkip: () => void;
}

export const ReasoningControls: React.FC<ReasoningControlsProps> = ({ 
  onAdopt, 
  onReReason, 
  onSkip 
}) => {
  return (
    <div className="flex gap-2 pt-2">
      <button 
        onClick={(e) => { e.stopPropagation(); onAdopt(); }}
        className="px-3 py-1.5 bg-success text-white rounded-xl text-xs font-medium hover:bg-success/90 transition-colors"
      >
        ✅ 采纳此判定
      </button>
      <button 
        onClick={(e) => { e.stopPropagation(); onReReason(); }}
        className="px-3 py-1.5 bg-bg-card border border-border text-text-secondary rounded-xl text-xs font-medium hover:bg-bg-hover transition-colors"
      >
        🔄 重新推理
      </button>
      <button 
        onClick={(e) => { e.stopPropagation(); onSkip(); }}
        className="px-3 py-1.5 bg-bg-card border border-border text-text-secondary rounded-xl text-xs font-medium hover:bg-bg-hover transition-colors"
      >
        ⏭️ 跳过
      </button>
    </div>
  );
};
```

- [ ] **Step 2: 验证组件无语法错误**

运行：`npx tsc --noEmit`

---

### Task 8: 创建 ReasoningHeader 组件

**Files:**
- Create: `src/components/reasoning/ReasoningHeader.tsx`

- [ ] **Step 1: 创建标题和执行按钮组件**

```typescript
// src/components/reasoning/ReasoningHeader.tsx
import React from 'react';

interface ReasoningHeaderProps {
  loading: boolean;
  onReasoning: () => void;
}

export const ReasoningHeader: React.FC<ReasoningHeaderProps> = ({ loading, onReasoning }) => {
  return (
    <div className="flex items-center justify-between mb-4">
      <h4 className="text-sm font-semibold text-text-primary flex items-center gap-2">
        <span>智能推理</span>
        <span 
          className="px-2 py-0.5 rounded-md text-[10px] font-medium" 
          style={{ background: 'rgba(167,139,250,0.15)', color: 'var(--accent-purple)' }}
        >
          本地模型
        </span>
      </h4>
      <button
        onClick={(e) => { e.stopPropagation(); e.preventDefault(); onReasoning(); }}
        disabled={loading}
        className={`px-4 py-1.5 rounded-xl text-xs font-medium transition-all ${
          loading
            ? 'bg-bg-hover text-text-muted cursor-not-allowed'
            : 'text-white hover:opacity-90 active:opacity-80 shadow-sm'
        }`}
        style={!loading ? { background: 'var(--brand-gradient)' } : undefined}
      >
        {loading ? (
          <span className="flex items-center gap-1.5">
            <svg className="animate-spin w-3 h-3" viewBox="0 0 24 24" fill="none">
              <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"/>
              <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"/>
            </svg>
            <span>推理中...</span>
          </span>
        ) : '执行推理'}
      </button>
    </div>
  );
};
```

- [ ] **Step 2: 验证组件无语法错误**

运行：`npx tsc --noEmit`

---

### Task 9: 创建 EmptyState 和 ErrorView 组件

**Files:**
- Create: `src/components/reasoning/EmptyState.tsx`
- Create: `src/components/reasoning/ErrorView.tsx`

- [ ] **Step 1: 创建 EmptyState 组件**

```typescript
// src/components/reasoning/EmptyState.tsx
import React from 'react';

export const EmptyState: React.FC = () => {
  return (
    <p className="text-xs text-text-muted">点击"执行推理"分析此条款的合规性</p>
  );
};
```

- [ ] **Step 2: 创建 ErrorView 组件**

```typescript
// src/components/reasoning/ErrorView.tsx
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
```

- [ ] **Step 3: 验证组件无语法错误**

运行：`npx tsc --noEmit`

---

### Task 10: 重构 ReasoningPanel 主组件

**Files:**
- Modify: `src/components/ReasoningPanel.tsx`

- [ ] **Step 1: 重写 ReasoningPanel 组件**

```typescript
// src/components/ReasoningPanel.tsx
import React, { useMemo, useCallback } from 'react';
import { RegulationArticle } from '../types';
import { useRegulationStore } from '../store/regulationStore';
import { useReasoningState } from '../hooks/useReasoningState';
import { ReasoningService } from '../services/ReasoningService';
import { AdoptedResultView } from './reasoning/AdoptedResultView';
import { ReasoningResultView } from './reasoning/ReasoningResultView';
import { ReasoningHeader } from './reasoning/ReasoningHeader';
import { ErrorView } from './reasoning/ErrorView';
import { EmptyState } from './reasoning/EmptyState';

interface ReasoningPanelProps {
  article: RegulationArticle;
}

const ReasoningPanel: React.FC<ReasoningPanelProps> = ({ article }) => {
  const { articles: allArticles, updateArticleStatus, updateArticleReasoning } = useRegulationStore();
  
  const {
    reasoningResult,
    loading,
    error,
    adopted,
    showDetails,
    startReasoning,
    completeReasoning,
    failReasoning,
    adoptResult,
    skipResult,
    toggleDetails,
  } = useReasoningState(article);

  const reasoningService = useMemo(() => new ReasoningService({
    getHistoricalArticles: () => allArticles,
    updateArticleStatus,
    updateArticleReasoning,
    saveReasoningLog: window.electronAPI?.saveReasoningLog,
  }), [allArticles, updateArticleStatus, updateArticleReasoning]);

  const handleReasoning = useCallback(async () => {
    if (loading) return;

    startReasoning();

    try {
      const result = await reasoningService.performReasoning(article);
      completeReasoning(result);
      reasoningService.saveReasoningLog(article, result);
    } catch (err: any) {
      failReasoning(err?.message || '推理过程发生未知错误');
    }
  }, [article, loading, reasoningService, startReasoning, completeReasoning, failReasoning]);

  const handleAdopt = useCallback(async () => {
    if (!reasoningResult) return;

    await reasoningService.adoptReasoning(article.id, reasoningResult);
    adoptResult();
  }, [article.id, reasoningResult, reasoningService, adoptResult]);

  // 已采纳状态
  if (adopted && reasoningResult && !showDetails) {
    return (
      <AdoptedResultView 
        result={reasoningResult}
        onViewDetails={toggleDetails}
        onReReason={handleReasoning}
      />
    );
  }

  return (
    <div className="p-5">
      <div className="bg-bg-dark rounded-xl border border-border p-4">
        <ReasoningHeader 
          loading={loading}
          onReasoning={handleReasoning}
        />
        
        {error && (
          <ErrorView error={error} />
        )}

        {reasoningResult && (
          <ReasoningResultView 
            result={reasoningResult}
            onAdopt={handleAdopt}
            onReReason={handleReasoning}
            onSkip={skipResult}
          />
        )}

        {!reasoningResult && !error && !loading && (
          <EmptyState />
        )}
      </div>
    </div>
  );
};

export default ReasoningPanel;
```

- [ ] **Step 2: 验证重构后无语法错误**

运行：`npx tsc --noEmit`

---

### Task 11: 最终验证

- [ ] **Step 1: 运行 TypeScript 编译检查**

```bash
npx tsc --noEmit
```

预期：无错误输出

- [ ] **Step 2: 运行开发服务器验证功能**

```bash
npm run dev
```

预期：应用正常启动，ReasoningPanel 功能正常

- [ ] **Step 3: 提交代码**

```bash
git add src/types/index.ts src/services/ src/hooks/ src/components/reasoning/ src/components/ReasoningPanel.tsx
git commit -m "refactor: 分离 ReasoningPanel 职责，提取服务层、Hook 和子组件"
```

---

## 回归测试清单

### 主链路测试
- [ ] 点击"执行推理"按钮，验证加载状态正确显示
- [ ] 推理完成后，验证结果正确显示（结论、置信度、推理链路、来源条款）
- [ ] 点击"采纳此判定"，验证文章状态更新正确
- [ ] 已采纳状态下点击"查看详情"，验证展开详情正常
- [ ] 已采纳状态下点击"重新推理"，验证重新推理功能正常

### 边界情况测试
- [ ] 推理失败时，验证错误信息正确显示
- [ ] 快速连续点击"执行推理"，验证不会重复提交
- [ ] 推理过程中切换条款再切换回来，验证状态正确保留
- [ ] electronAPI 不可用时，验证日志保存失败不影响结果展示

### 数据状态测试
- [ ] 已有推理结果的条款，验证加载时正确恢复状态
- [ ] logicChain 为空时，验证推理链路区域正确处理
- [ ] confidence 边界值（0、100）时，验证置信度条正确显示

---

## 架构对比图

```
重构前架构：
┌─────────────────────────────────────────┐
│           ReasoningPanel 组件           │
├─────────────────────────────────────────┤
│ • UI 状态管理 (loading, error, adopted) │
│ • 业务逻辑处理 (推理执行、结果采纳)     │
│ • 数据持久化 (electronAPI、store)       │
│ • 多种状态渲染逻辑                      │
└─────────────────────────────────────────┘

重构后架构：
┌─────────────────────────────────────────┐
│           ReasoningPanel 组件           │
│  (组装和协调角色，约150行)              │
└─────────────────────────────────────────┘
                    │
        ┌───────────┼───────────┐
        ▼           ▼           ▼
┌──────────────┐ ┌──────────────┐ ┌──────────────┐
│ useReasoning │ │ Reasoning    │ │ 子组件群      │
│ State Hook   │ │ Service      │ │              │
│ (状态管理)   │ │ (业务逻辑)   │ │ (UI 渲染)    │
└──────────────┘ └──────────────┘ └──────────────┘
```

---

## 收益预期

| 指标 | 重构前 | 重构后 | 提升 |
|------|--------|--------|------|
| 主组件代码行数 | 289行 | ~150行 | 48%↓ |
| 函数平均行数 | 30+行 | 15行以内 | 50%↓ |
| 业务逻辑可测试性 | 难以测试 | 可独立测试 | 显著提升 |
| 代码复用性 | 低 | 高 | 显著提升 |
| 维护成本 | 高 | 低 | 显著降低 |
