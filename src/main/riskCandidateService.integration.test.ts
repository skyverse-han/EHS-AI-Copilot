import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { getDB, closeDB } from '../db/database';
import { CURRENT_SCHEMA_VERSION, initDatabase } from '../db/init';
import { saveSettings } from '../db/settings';
import { calculateRiskCandidateLec } from '../contracts/riskCandidates';
import { companySessionGate } from './sessionGate';
import { previewRegulationScope } from '../db/regulationScope';
import { RiskFollowupService } from './riskFollowupService';
import { RiskCandidateService } from './riskCandidateService';

vi.mock('electron', () => ({ BrowserWindow: {}, safeStorage: { isEncryptionAvailable: () => false } }));

const companyId = 'test-company';
const credential = 'isolated-loopback-key';
const proposal = {
  hazardSource: '高温金属飞溅',
  hazardCategory: 'energy',
  accidentType: '灼烫',
  verification: '核实飞溅防护和隔离状况',
  citations: ['R1'],
};
const modelResponse = (item = proposal) => JSON.stringify({ items: [item] });
const counts = () => ['dp_risk_items', 'risk_candidate_adoptions']
  .map(table => getDB().prepare(`SELECT count(*) AS count FROM ${table}`).pluck().get());
let directory: string;
let server: Server | undefined;

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'risk-candidate-test-'));
  initDatabase(directory);
  companySessionGate.initialize(companyId);
  getDB().exec(`
    INSERT INTO companies(id, name, contact_person, created_at, updated_at)
      VALUES ('test-company','测试公司私有名称','测试联系人',1,1),('other','其他测试企业',NULL,1,1);
    INSERT INTO dp_activities(id, company_id, name, activity_type, status) VALUES
      (1,'test-company','车间焊接','regular','confirmed'),
      (2,'test-company','草稿焊接','regular','draft'),
      (3,'other','其他公司焊接','regular','confirmed'),
      (4,'test-company','无匹配项目','regular','confirmed');
    INSERT INTO regulation_files(id,file_name,file_type,upload_time,vault_file_path,regulation_name)
      VALUES ('private-reg-id','不可传原文.pdf','pdf',1,'private-path.md','安全法规');
    INSERT INTO articles(id,regulation_file_id,article_number,content)
      VALUES ('private-article-id','private-reg-id','第一条','焊接现场应采取火花飞溅防护。'),
             ('unrelated','private-reg-id','第二条','不相关的满载电梯检验。');
  `);
  saveSettings({ apiProvider: 'custom', apiBaseUrl: 'http://127.0.0.1:1/v1/chat/completions',
    apiModel: 'test-model', apiKey: credential, apiEnabled: true });
});

afterEach(async () => {
  if (server) {
    server.closeAllConnections();
    await new Promise<void>(resolve => server!.close(() => resolve()));
    server = undefined;
  }
  vi.restoreAllMocks();
  closeDB();
  const resolved = fs.realpathSync(directory);
  if (path.dirname(resolved) !== fs.realpathSync(os.tmpdir()) || !path.basename(resolved).startsWith('risk-candidate-test-')) {
    throw new Error('测试目录超出预期范围');
  }
  fs.rmSync(resolved, { recursive: true, force: true });
});

describe('危险源候选（隔离 SQLite）', () => {
  it('调用受控回环 API、只发送最小资料，人工采纳和重启幂等保留真实引用审计', async () => {
    let body = '';
    let authorization: string | undefined;
    server = createServer(async (req, res) => {
      authorization = req.headers.authorization;
      for await (const chunk of req) body += String(chunk);
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message: { content: modelResponse() } }] }));
    });
    await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve));
    const address = server.address() as { port: number };
    saveSettings({ apiBaseUrl: `http://127.0.0.1:${address.port}/v1/chat/completions` });
    const service = new RiskCandidateService();
    const session = companySessionGate.getSession();
    const { items: [candidate] } = await service.generate(1, session);
    expect(authorization).toBe(`Bearer ${credential}`);
    const prompt = JSON.parse(body).messages[0].content;
    expect(JSON.parse(prompt.split('\n').at(-1))).toEqual({
      activityName: '车间焊接', activityType: 'regular',
      sources: [{ alias: 'R1', excerpt: '焊接现场应采取火花飞溅防护。' }],
    });
    for (const secret of ['测试公司私有名称', '测试联系人', 'private-path.md', 'private-article-id', '不相关', credential]) {
      expect(body).not.toContain(secret);
    }
    expect(candidate.citations).toEqual([{
      regulationName: '安全法规', articleNumber: '第一条', articleId: 'private-article-id',
      excerpt: '焊接现场应采取火花飞溅防护。',
    }]);
    expect(counts()).toEqual([0, 0]);
    const input = { candidateId: candidate.id, l: 2, e: 4, c: 20 };
    expect(() => service.adopt({ ...input, l: '2' }, session)).toThrow(/L、E、C/);
    expect(() => service.adopt({ ...input, e: 0 }, session)).toThrow(/L、E、C/);
    const result = service.adopt(input, session);
    expect(result).toEqual({ riskId: 1, activityId: 1, lecD: 160, riskLevel: 'orange' });
    expect(getDB().prepare('SELECT legal_basis, ai_adjusted FROM dp_risk_items').get())
      .toEqual({ legal_basis: '["安全法规 第一条"]', ai_adjusted: 0 });
    closeDB();
    initDatabase(directory);
    const restarted = new RiskCandidateService();
    expect(restarted.adopt(input, session)).toEqual(result);
    expect(counts()).toEqual([1, 1]);
    const audit = getDB().prepare('SELECT * FROM risk_candidate_adoptions').get() as Record<string, unknown>;
    expect(audit).toMatchObject({ candidate_id: candidate.id, model: 'test-model', lec_l: 2, lec_e: 4, lec_c: 20,
      prompt_version: 'risk-candidates-v1', adopted_at: expect.any(Number) });
    expect(JSON.parse(String(audit.citations_json))[0]).toEqual({ ...candidate.citations[0], hash: expect.stringMatching(/^[a-f0-9]{64}$/) });
    expect(JSON.parse(String(audit.suggestion_json)).verification).toBe(proposal.verification);
    expect(JSON.stringify(audit)).not.toContain(credential);
    expect(() => restarted.adopt({ ...input, c: 30 }, session)).toThrow(/已采纳/);
    getDB().exec('DELETE FROM dp_risk_items WHERE id = 1');
    expect(() => restarted.adopt(input, session)).toThrow(/已删除/);
    expect(counts()).toEqual([0, 1]);
  });

  it('API 关闭、未确认及跨企业活动不会发送请求，拒绝评分和伪造引用', async () => {
    const transport = vi.fn<typeof import('./apiClient').callReasoning>();
    const service = new RiskCandidateService(transport);
    const session = companySessionGate.getSession();
    await expect(service.generate(2, session)).rejects.toThrow(/确认/);
    await expect(service.generate(3, session)).rejects.toThrow(/确认/);
    saveSettings({ apiEnabled: false });
    await expect(service.generate(1, session)).rejects.toThrow(/启用/);
    expect(transport).not.toHaveBeenCalled();
    saveSettings({ apiEnabled: true });
    transport.mockResolvedValueOnce(modelResponse({ ...proposal, lecD: 800 } as typeof proposal));
    await expect(service.generate(1, session)).rejects.toThrow(/字段无效/);
    transport.mockResolvedValueOnce(modelResponse({ ...proposal, citations: ['R2'] }));
    await expect(service.generate(1, session)).rejects.toThrow(/未提供/);
    transport.mockRejectedValueOnce(new Error(credential));
    await expect(service.generate(1, session)).rejects.toThrow(/^AI API 请求失败/);
    transport.mockResolvedValueOnce(modelResponse({ ...proposal, citations: [] }));
    await expect(service.generate(4, session)).resolves.toMatchObject({ items: [{ citations: [] }] });
    expect(counts()).toEqual([0, 0]);
  });

  it('等待期间修改活动或切换企业会拒绝迟到回包', async () => {
    let reply: (value: string) => void;
    const transport = vi.fn(() => new Promise<string>(resolve => { reply = resolve; }));
    const service = new RiskCandidateService(transport);
    const session = companySessionGate.getSession();
    let request = service.generate(1, session);
    getDB().exec("UPDATE dp_activities SET name = '重新确认的焊接' WHERE id = 1");
    reply!(modelResponse());
    await expect(request).rejects.toThrow(/已变更/);

    const controller = new AbortController();
    const lease = companySessionGate.enter(session, () => controller.abort());
    request = service.generate(1, session, controller.signal).finally(lease.release);
    const transition = companySessionGate.transition('other', () => undefined);
    expect(controller.signal.aborted).toBe(true);
    reply!(modelResponse());
    await expect(request).rejects.toThrow(/企业会话已变更/);
    await transition;
    expect(counts()).toEqual([0, 0]);
  });

  it('采纳会核验活动、完整原条款、有效期和事务回滚', async () => {
    const service = new RiskCandidateService(async () => modelResponse());
    const session = companySessionGate.getSession();
    const next = async () => ({
      candidateId: (await service.generate(1, session)).items[0].id, l: 1, e: 1, c: 20,
    });
    const activityChanged = await next();
    getDB().exec("UPDATE dp_activities SET activity_type = 'unusual' WHERE id = 1");
    expect(() => service.adopt(activityChanged, session)).toThrow(/活动已变更/);
    const stale = await next();
    getDB().exec("UPDATE articles SET content = content || '经修订' WHERE id = 'private-article-id'");
    expect(() => service.adopt(stale, session)).toThrow(/条款已变更/);
    const expired = await next();
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 15 * 60_000 + 1);
    expect(() => service.adopt(expired, session)).toThrow(/已过期/);
    clock.mockRestore();
    const otherSession = await next();
    await companySessionGate.transition(companyId, () => undefined);
    expect(() => service.adopt(otherSession, companySessionGate.getSession())).toThrow(/会话已变更/);
    const currentSession = companySessionGate.getSession();
    const candidate = (await service.generate(1, currentSession)).items[0];
    const input = { candidateId: candidate.id, l: 1, e: 1, c: 20 };
    getDB().exec(`
      CREATE TRIGGER simulate_failure BEFORE INSERT ON risk_candidate_adoptions
      BEGIN SELECT RAISE(ABORT, 'audit insert failed'); END
    `);
    expect(() => service.adopt(input, currentSession)).toThrow(/audit insert failed/);
    expect(counts()).toEqual([0, 0]);
    getDB().exec('DROP TRIGGER simulate_failure');
    expect(service.adopt(input, currentSession)).toMatchObject({ lecD: 20, riskLevel: 'blue' });
    expect(counts()).toEqual([1, 1]);
  });

  it('从 schema9 升级仅增加采纳表，保留活动、风险和旧库备份', () => {
    const db = getDB();
    db.exec(`
      DROP TABLE risk_candidate_adoptions;
      UPDATE settings SET value = '9' WHERE key = 'schema_version';
      INSERT INTO dp_risk_items(activity_id, company_id, hazard_source, hazard_category, accident_type, risk_level)
        VALUES (1,'test-company','旧条目','energy','灼烫','blue');
    `);
    const schema = () => getDB().prepare("SELECT name, sql FROM sqlite_master ORDER BY name").all();
    const before = schema();
    initDatabase(directory);
    expect(schema().filter((row: any) => row.name !== 'risk_candidate_adoptions' && row.name !== 'sqlite_autoindex_risk_candidate_adoptions_1')).toEqual(before);
    expect(getDB().prepare("SELECT value FROM settings WHERE key = 'schema_version'").pluck().get()).toBe(String(CURRENT_SCHEMA_VERSION));
    expect(counts()).toEqual([1, 0]);
    expect(getDB().pragma('foreign_key_check')).toEqual([]);
    const backup = new Database(path.join(directory, 'compliance-vault.db.backup'), { readonly: true });
    try {
      expect(backup.prepare("SELECT value FROM settings WHERE key = 'schema_version'").pluck().get()).toBe('9');
    } finally {
      backup.close();
    }
  });

  it('范围在生成时校验和冻结，空选择不检索，采纳保留两个链路的范围审计', async () => {
    const session = companySessionGate.getSession();
    getDB().exec(`
      INSERT INTO regulation_files(id,file_name,file_type,upload_time,vault_file_path,regulation_name)
        VALUES ('excluded-reg','其他.pdf','pdf',1,'other.md','范围外法规');
      INSERT INTO articles(id,regulation_file_id,article_number,content)
        VALUES ('excluded-article','excluded-reg','第一条','焊接范围外内容不应进入提示词。');
    `);
    const preview = previewRegulationScope('2026-01-01');
    const scope = { asOf: preview.asOf, revision: preview.revision, fileIds: ['private-reg-id'], reason: '核实历史适用依据' };
    const transport = vi.fn<typeof import('./apiClient').callReasoning>(async () => modelResponse());
    const service = new RiskCandidateService(transport);
    await expect(service.generate(4, session, undefined, { ...scope, revision: 'stale' })).rejects.toThrow(/重新确认/);
    expect(transport).not.toHaveBeenCalled();
    const generated = await service.generate(1, session, undefined, scope);
    expect(generated.regulationScope?.files.map(file => file.fileId)).toEqual(scope.fileIds);
    expect(generated.items[0].citations.map(citation => citation.articleId)).toEqual(['private-article-id']);
    expect(transport.mock.calls[0][1]).not.toContain('范围外内容');
    getDB().exec("UPDATE regulation_files SET regulation_name = '修改范围元数据' WHERE id = 'private-reg-id'");
    // Citation hash continues to protect cited metadata; restore it before adoption.
    getDB().exec("UPDATE regulation_files SET regulation_name = '安全法规' WHERE id = 'private-reg-id'");
    const adopted = service.adopt({ candidateId: generated.items[0].id, l: 1, e: 1, c: 1 }, session);
    const audit = getDB().prepare('SELECT suggestion_json FROM risk_candidate_adoptions').pluck().get() as string;
    expect(JSON.parse(audit).regulationScope).toEqual(generated.regulationScope);

    const emptyScope = { ...scope, fileIds: [], reason: undefined };
    transport.mockResolvedValue(modelResponse({ ...proposal, citations: [] }));
    const empty = await service.generate(1, session, undefined, emptyScope);
    expect(empty.items[0].citations).toEqual([]);
    expect(JSON.parse(transport.mock.calls.at(-1)![1].split('\n').at(-1)!).sources).toEqual([]);

    const followupTransport = vi.fn<typeof import('./apiClient').callReasoning>(async () => JSON.stringify({ items: [{ hierarchy: 'engineering', controlLevel: 'post',
      content: '设置隔离设施', responsibleRole: '作业岗位', verification: '现场核实', citations: [] }] }));
    const followup = new RiskFollowupService(followupTransport);
    await expect(followup.generate({ kind: 'control', riskId: adopted.riskId, regulationScope: { ...emptyScope, asOf: 'invalid' } }, session)).rejects.toThrow();
    expect(followupTransport).not.toHaveBeenCalled();
    const controls = await followup.generate({ kind: 'control', riskId: adopted.riskId, regulationScope: emptyScope }, session);
    expect(JSON.parse(followupTransport.mock.calls[0][1].split('\n').at(-1)!).sources).toEqual([]);
    getDB().exec("UPDATE regulation_files SET effective_date = '2025-01-01' WHERE id = 'private-reg-id'");
    followup.adopt({ candidateId: controls.items[0].id }, session);
    const source = getDB().prepare('SELECT source_json FROM risk_followup_adoptions').pluck().get() as string;
    expect(JSON.parse(source).regulationScope).toEqual(controls.regulationScope);
    expect(JSON.parse(source).risk.id).toBe(adopted.riskId);
  });

  it('保持 LEC 严格大于的等级阈值', () => {
    expect([20, 21, 70, 71, 160, 161].map(d => calculateRiskCandidateLec(d, 1, 1).riskLevel))
      .toEqual(['blue', 'yellow', 'yellow', 'orange', 'orange', 'red']);
  });
});
