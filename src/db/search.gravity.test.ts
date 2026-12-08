import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { searchArticlesOptionsSchema } from '../contracts/documents';
import { closeDB, getDB } from './database';
import { initDatabase } from './init';
import { searchArticles } from './search';

const dirs: string[] = [];

function open() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gravity-search-'));
  dirs.push(dir);
  initDatabase(dir);
}

function file(id = 'f') {
  getDB().prepare(
    "INSERT INTO regulation_files(id,file_name,file_type,upload_time,vault_file_path,regulation_name) VALUES (?,?,'pdf',1,'test.md','安全法规')",
  ).run(id, id);
}

afterEach(() => {
  closeDB();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('法条引力检索返回体积', () => {
  it('schema 只接受 gravitySnippet 120，且仍然 strict', () => {
    expect(searchArticlesOptionsSchema.parse({ limit: 200, gravitySnippet: 120 })).toEqual({
      limit: 200,
      gravitySnippet: 120,
    });
    expect(searchArticlesOptionsSchema.parse({}).gravitySnippet).toBeUndefined();
    expect(searchArticlesOptionsSchema.safeParse({ gravitySnippet: 121 }).success).toBe(false);
    expect(searchArticlesOptionsSchema.safeParse({ gravitySnippet: '120' }).success).toBe(false);
    expect(searchArticlesOptionsSchema.safeParse({ gravitySnippet: 120, extra: true }).success).toBe(false);
  });

  it('全文 includes 过滤并截断到 120，默认搜索仍返回全文', () => {
    open();
    file();
    const keyword = '引力专用词';
    const longContent = `${'甲'.repeat(120)}${keyword}${'乙'.repeat(40)}`;
    const englishContent = 'emergency response checklist';
    const db = getDB();
    db.prepare(`
      INSERT INTO articles(
        id, regulation_file_id, article_number, title, content,
        notes, non_compliance_description, non_compliance_remediation_plan,
        reasoning_source_article_id, reasoning_logic_chain,
        assessment_status, is_compliant, judgment_method, judgment_time, judgment_confidence
      ) VALUES ('long','f','第一条','无关标题',?,
        '备注不应下发','不合规说明不应下发','整改措施不应下发',
        'src-1','推理长文本不应下发',
        'compliant',1,'manual',42,0.5)
    `).run(longContent);
    db.prepare(`
      INSERT INTO articles(id, regulation_file_id, article_number, title, content)
      VALUES ('title-only','f','第二条',?,'这条正文没有目标词')
    `).run(keyword);
    db.prepare(`
      INSERT INTO articles(id, regulation_file_id, article_number, title, content)
      VALUES ('english-case','f','第三条','英文条款',?)
    `).run(englishContent);

    const full = searchArticles(keyword);
    const longItem = full.items.find(item => item.article.id === 'long');
    expect(longItem?.content).toBe(longContent);
    expect(longItem?.article.content).toBe(longContent);
    expect(longItem?.article.notes).toBe('备注不应下发');
    expect(longItem?.article.nonComplianceDetail?.description).toBe('不合规说明不应下发');
    expect(longItem?.article.reasoningResult?.logicChain).toBe('推理长文本不应下发');
    expect(full.items.map(item => item.article.id)).toContain('title-only');
    expect(full.items.map(item => item.article.id)).not.toContain('english-case');

    const gravity = searchArticles(keyword, { gravitySnippet: 120 });
    expect(gravity.items.map(item => item.article.id)).toEqual(['long']);
    const snippet = longContent.substring(0, 120) + '...';
    const item = gravity.items[0];
    expect(snippet).toHaveLength(123);
    expect(item.content).toBe(snippet);
    expect(item.article.content).toBe(snippet);
    expect(item.content.includes(keyword)).toBe(false);
    expect(item.article.id).toBe('long');
    expect(item.article.regulationFileId).toBe('f');
    expect(item.article.articleNumber).toBe('第一条');
    expect(item.regulationFileId).toBe('f');
    expect(item.articleNumber).toBe('第一条');
    expect(item.article.isCompliant).toBe(true);
    expect(item.article.judgmentMethod).toBe('manual');
    expect(item.article.judgmentTime).toBe(42);
    expect(item.article.judgmentConfidence).toBe(0.5);
    expect(item.article.notes).toBeUndefined();
    expect(item.article.nonComplianceDetail).toBeUndefined();
    expect(item.article.reasoningResult?.sourceArticleId).toBe('src-1');
    expect(item.article.reasoningResult?.logicChain).toBeUndefined();
    expect(JSON.stringify(item)).not.toContain('备注不应下发');
    expect(JSON.stringify(item)).not.toContain('不合规说明不应下发');
    expect(JSON.stringify(item)).not.toContain('整改措施不应下发');
    expect(JSON.stringify(item)).not.toContain('推理长文本不应下发');
    expect(gravity.total).toBe(1);
    expect(gravity.hasMore).toBe(false);

    expect(getDB().prepare("SELECT id FROM articles WHERE content LIKE ? ESCAPE '\\'").get('%Emergency%')).toEqual({ id: 'english-case' });
    expect(searchArticles('Emergency').items.map(row => row.article.id)).toContain('english-case');
    expect(searchArticles('Emergency').items.find(row => row.article.id === 'english-case')?.content).toBe(englishContent);
    const mismatched = searchArticles('Emergency', { gravitySnippet: 120 });
    expect(mismatched.items.map(row => row.article.id)).not.toContain('english-case');
    expect(mismatched.total).toBe(0);
    const exactCase = searchArticles('emergency', { gravitySnippet: 120 });
    expect(exactCase.items.map(row => row.article.id)).toContain('english-case');
    expect(exactCase.items.find(row => row.article.id === 'english-case')?.content).toBe(englishContent);
  });

  it('引力路径沿用四字段 LIKE 分页，total 只计正文命中，hasMore 看本页是否取完', () => {
    open();
    file();
    const keyword = '分页锚点';
    const insert = getDB().prepare(
      'INSERT INTO articles(id, regulation_file_id, article_number, title, content) VALUES (?,?,?,?,?)',
    );
    insert.run('title-a', 'f', '1', keyword, '无此锚A');
    insert.run('title-b', 'f', '2', keyword, '无此锚B');
    insert.run('title-c', 'f', '3', keyword, '无此锚C');
    insert.run('body', 'f', '4', '其他', `正文里有${keyword}`);

    const narrow = searchArticles(keyword, { gravitySnippet: 120, limit: 2 });
    expect(narrow.items).toEqual([]);
    expect(narrow.total).toBe(0);
    expect(narrow.hasMore).toBe(true);

    const wide = searchArticles(keyword, { gravitySnippet: 120, limit: 10 });
    expect(wide.items.map(item => item.article.id)).toEqual(['body']);
    expect(wide.items[0].content).toBe(`正文里有${keyword}`);
    expect(wide.total).toBe(1);
    expect(wide.hasMore).toBe(false);
    expect(searchArticles(keyword, { limit: 10 }).total).toBe(4);
  });

  it('英文关键词沿用默认 FTS 候选，不把 LIKE 子串额外算进来', () => {
    open();
    file();
    const db = getDB();
    db.prepare(`
      INSERT INTO articles(id, regulation_file_id, article_number, title, content)
      VALUES ('prefix','f','1','标题','emergency drill')
    `).run();
    db.prepare(`
      INSERT INTO articles(id, regulation_file_id, article_number, title, content)
      VALUES ('embedded','f','2','标题','xxemergency drill')
    `).run();
    db.prepare(`
      INSERT INTO articles(id, regulation_file_id, article_number, title, content)
      VALUES ('title-only','f','3','emergency title','正文没有这个英文词')
    `).run();

    const keyword = 'emergency';
    const normal = searchArticles(keyword, { limit: 200 });
    const normalIds = normal.items.map(item => item.article.id);
    expect(normalIds).toContain('prefix');
    expect(normalIds).not.toContain('embedded');

    const gravity = searchArticles(keyword, { gravitySnippet: 120, limit: 200 });
    const expected = normal.items
      .filter(item => item.article.content.includes(keyword))
      .map(item => item.article.id);
    expect(gravity.items.map(item => item.article.id)).toEqual(expected);
    expect(expected).toEqual(['prefix']);
    expect(gravity.items[0].content).toBe('emergency drill');
  });
});
