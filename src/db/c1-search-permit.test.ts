import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { initDatabase } from './init';
import { getDB, closeDB } from './database';
import { searchArticles, refreshArticleSearchIndex, rebuildArticleSearchIndex } from './search';
import type { WorkPermitAction, WorkPermitUpdate } from '../contracts/workPermits';
import { addCertificate, addPersonnel, createWorkType, createWorkPermit, getWorkPermitById, updateWorkPermit, transitionWorkPermitLifecycle } from './workPermits';
const dirs: string[] = [];
function open() { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-search-')); dirs.push(dir); initDatabase(dir); return dir; }
function file(id = 'f') { getDB().prepare("INSERT INTO regulation_files(id,file_name,file_type,upload_time,vault_file_path,regulation_name) VALUES (?,?,'pdf',1,'test.md','安全法规')").run(id,id); }
function rows(n: number) { const db = getDB(); const insert = db.prepare("INSERT INTO articles(id,regulation_file_id,article_number,content) VALUES (?,'f',?,'消防安全 emergency equipment')"); db.transaction(() => { for(let i=0;i<n;i++) insert.run(String(i),String(i)); })(); }
afterEach(() => { closeDB(); for (const dir of dirs.splice(0)) fs.rmSync(dir,{recursive:true,force:true}); });
describe('C1 增量搜索与许可门禁（真实SQLite）', () => {
 it('修复旧索引，直接写入、改名、删除和级联同步；重开与企业切换隔离', () => {
   const dir = open(); file(); rows(3);
   getDB().exec("CREATE VIRTUAL TABLE IF NOT EXISTS articles_fts USING fts5(article_id UNINDEXED,regulation_name,article_number,title,content); DELETE FROM articles_fts;");
   expect(searchArticles('emergency').total).toBe(3);
   const changes = getDB().prepare('SELECT total_changes() n').get() as any;
   expect(searchArticles('消防',{limit:2,page:2}).items).toHaveLength(1);
   searchArticles('emergency');
   expect((getDB().prepare('SELECT total_changes() n').get() as any).n).toBe(changes.n);
   getDB().exec("UPDATE articles SET content='newword' WHERE id='0'; DELETE FROM articles WHERE id='1'; UPDATE regulation_files SET regulation_name='renamed' WHERE id='f';");
   expect(searchArticles('newword').total).toBe(1);
   expect(searchArticles('renamed').total).toBe(2);
   refreshArticleSearchIndex('0'); refreshArticleSearchIndex('0');
   expect(searchArticles('newword').total).toBe(1);
   closeDB(); initDatabase(dir); expect(searchArticles('newword').total).toBe(1);
   getDB().exec("INSERT INTO articles(id,regulation_file_id,article_number,content) VALUES ('direct','f','4','directinsert');");
   expect(searchArticles('directinsert').total).toBe(1);
   getDB().exec("DELETE FROM regulation_files WHERE id='f';");
   expect((getDB().prepare('SELECT count(*) n FROM articles_fts').get() as any).n).toBe(0);
   closeDB(); open(); expect(searchArticles('newword').total).toBe(0);
   rebuildArticleSearchIndex(); expect(searchArticles('% OR 1=1').total).toBe(0);
 });
 it('旧FTS首次初始化随外层事务回滚后恢复触发器，英文命中不能掩盖漏索引', () => {
   open(); file(); rows(2);
   const db=getDB();
   db.exec("CREATE VIRTUAL TABLE articles_fts USING fts5(article_id UNINDEXED,regulation_name,article_number,title,content)");
   expect(() => db.transaction(() => {
     refreshArticleSearchIndex('0');
     throw new Error('batch failed');
   })()).toThrow('batch failed');
   db.exec("UPDATE articles SET content='recoverytoken' WHERE id='0'");
   // 另一条FTS命中确保不会因零结果进入LIKE兜底而假通过。
   db.exec("INSERT INTO articles_fts VALUES ('1','安全法规','1','','recoverytoken')");
   expect(searchArticles('recoverytoken').items.map(x=>x.article.id)).toContain('0');
 });
 it('已评价筛选在LIKE、FTS及兜底分页前执行，保持默认结果与法规范围', () => {
   open(); file(); file('other'); rows(240);
   const db = getDB();
   const insert = db.prepare("INSERT INTO articles(id,regulation_file_id,article_number,content,assessment_status,is_compliant) VALUES (?,'f',?,'消防安全 emergency equipment',?,?)");
   db.transaction(() => {
     for (let i = 0; i < 205; i++) insert.run(`assessed-${i}`, String(i), i % 2 ? 'compliant' : 'non_compliant', null);
     // 有效显式状态必须胜过相矛盾的旧值。
     insert.run('excluded-unassessed', 'x', 'unassessed', 1);
     insert.run('excluded-na', 'x', 'not_applicable', 0);
   })();
   // 模拟旧库中的无效状态及旧版不适用标记。
   db.pragma('ignore_check_constraints = ON');
   insert.run('legacy-true', 'x', 'invalid', 1);
   insert.run('legacy-false', 'x', '', 0);
   insert.run('legacy-na', 'x', 'invalid', 1);
   db.prepare("UPDATE articles SET judgment_method='not_applicable' WHERE id='legacy-na'").run();
   db.pragma('ignore_check_constraints = OFF');
   db.prepare("INSERT INTO articles(id,regulation_file_id,article_number,content,assessment_status) VALUES ('other-assessed','other','x','消防安全 emergency equipment','compliant')").run();
   for (const query of ['消防', 'emergency', 'mergency']) {
     const normal = searchArticles(query, { limit: 200 });
     expect(normal.total).toBe(451);
     expect(normal.items).toHaveLength(200);
     expect(searchArticles(query, { assessedOnly: false }).total).toBe(normal.total);
     const first = searchArticles(query, { assessedOnly: true, limit: 200 });
     expect(first.total).toBe(208);
     expect(first.items).toHaveLength(200);
     expect(first.hasMore).toBe(true);
     expect(first.items.every(item => item.article.isCompliant === true || item.article.isCompliant === false)).toBe(true);
     if (query === 'emergency') expect(first.items.every(item => typeof item.score === 'number')).toBe(true);
     const rest = searchArticles(query, { assessedOnly: true, limit: 200, page: 2 });
     expect(rest.items).toHaveLength(8);
     expect(rest.total).toBe(208);
     expect(rest.hasMore).toBe(false);
     const ids = [...first.items, ...rest.items].map(item => item.article.id);
     expect(new Set(ids).size).toBe(208);
     expect(ids).toEqual(expect.arrayContaining(['legacy-true', 'legacy-false', 'other-assessed']));
     expect(searchArticles(query, { assessedOnly: true, limit: 200, offset: 200 }).items).toEqual(rest.items);
     expect(searchArticles(query, { assessedOnly: true, regulationFileId: 'other' }).total).toBe(1);
     expect(searchArticles(query, { assessedOnly: true, regulationFileIds: ['f'] }).total).toBe(207);
     expect(searchArticles(query, { assessedOnly: true, regulationFileIds: [] }).total).toBe(0);
   }
 });
 it('提交必填及审核状态门禁，不允许通用更新绕过', () => {
   open(); const type=createWorkType({name:'测试',category:'custom'});
   const p=createWorkPermit({workTypeId:type.id,workLocation:'车间',workStartTime:1,workEndTime:2,workContent:'测试',applicantName:'甲',companyId:'test'});
   const person = addPersonnel(p.id, { name: '甲', role: '作业人员' }, 'test');
   addCertificate(person.id, { certificateType: type.name, certificateNumber: '001', issueDate: 0, expiryDate: 0 }, 'test');
   const act = (action: WorkPermitAction, note = '测试说明') => transitionWorkPermitLifecycle({
     id: p.id, expectedRevision: getWorkPermitById(p.id)!.revision, action, actor: '操作人', note,
   }, 'test');
   const update = (fields: object) => updateWorkPermit(p.id, {
     ...fields, expectedRevision: getWorkPermitById(p.id)!.revision,
   } as WorkPermitUpdate, 'test');
   expect(() => act('approve')).toThrow(/当前状态/);
   expect(() => update({status:'approved'})).toThrow(/基本资料/);
   expect(() => update({aiReportId:'fake'})).toThrow(/基本资料/);
   update({workContent:''});
   expect(() => act('submit')).toThrow(/地点、内容/);
   expect(getWorkPermitById(p.id)?.status).toBe('draft');
   update({workContent:'维修'}); act('submit');
   expect(() => act('submit')).toThrow(/当前状态/);
   expect(() => act('reject','')).toThrow(/说明/);
   act('reject','补充'); act('submit'); act('approve');
   expect(() => act('reject','迟到')).toThrow(/当前状态/);
   expect(getWorkPermitById(p.id)?.status).toBe('approved');
 });
 for(const n of [10000,50000]) it(`基准 ${n} 条款，热查询无全量写`, () => {
   open(); file(); const load=performance.now(); rows(n); const loaded=performance.now()-load;
   const first=performance.now(); searchArticles('emergency'); const repairMs=performance.now()-first;
   const before=(getDB().prepare('SELECT total_changes() n').get() as any).n;
   const measurements: Record<string,number[]> = { emergency:[], '消防':[] };
   for(const query of Object.keys(measurements)) for(let i=0;i<10;i++) { const t=performance.now(); expect(searchArticles(query,{limit:50,page:2}).total).toBe(n); measurements[query].push(performance.now()-t); }
   expect((getDB().prepare('SELECT total_changes() n').get() as any).n).toBe(before);
   process.stdout.write(JSON.stringify({n,loaded,repairMs,measurements,cpu:os.cpus()[0].model,ramGiB:os.totalmem()/2**30,platform:os.platform(),node:process.version})+"\n");
 },30000);
});
