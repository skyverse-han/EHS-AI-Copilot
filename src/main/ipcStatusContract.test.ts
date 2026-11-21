import { describe, expect, it } from 'vitest';
import {
  batchUpdateArticleStatusArgsSchema,
  updateArticleStatusArgsSchema,
} from '../contracts/ipc';

describe('条款状态 IPC 参数契约', () => {
  it('四态值仅接受有效判定来源', () => {
    expect(updateArticleStatusArgsSchema.safeParse(['article-1', 'not_applicable', 'manual']).success).toBe(true);
    expect(updateArticleStatusArgsSchema.safeParse(['article-1', true, 'auto', 82]).success).toBe(true);
    expect(updateArticleStatusArgsSchema.safeParse(['article-1', 'not_applicable', 'not_applicable']).success).toBe(false);
    expect(updateArticleStatusArgsSchema.safeParse(['article-1', true, 'pending_review']).success).toBe(false);
  });

  it('批量更新沿用相同的判定来源边界', () => {
    expect(batchUpdateArticleStatusArgsSchema.safeParse([['article-1'], 'not_applicable', 'manual']).success).toBe(true);
    expect(batchUpdateArticleStatusArgsSchema.safeParse([['article-1'], false, 'auto']).success).toBe(true);
    expect(batchUpdateArticleStatusArgsSchema.safeParse([['article-1'], false, 'not_applicable']).success).toBe(false);
    expect(batchUpdateArticleStatusArgsSchema.safeParse([['article-1'], null, 'pending_review']).success).toBe(false);
  });
});
