import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { initDatabase } from './init';
import { closeDB, getDB } from './database';
import { previewRegulationScope, resolveRegulationScope } from './regulationScope';
import { searchArticles } from './search';
const dirs: string[] = [];
function open() { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scope-')); dirs.push(dir); initDatabase(dir); }
function file(id: string, start: string | null, end?: string, status = 'in_force', series?: string, published = '2000-01-01') {
  getDB().prepare("INSERT INTO regulation_files(id,file_name,file_type,upload_time,vault_file_path,regulation_name,effective_date,publish_date) VALUES (?,?,'pdf',1,'test.md',?,?,?)").run(id,id,id,start,published);
  if(series) getDB().prepare('INSERT INTO regulation_version_members(file_id,series_id,sequence,label,legal_status,expires_on) VALUES (?,?,?,?,?,?)').run(id,series, Number((getDB().prepare('SELECT COUNT(*) n FROM regulation_version_members').get() as any).n)+1,id,status,end ?? null);
}
afterEach(() => { closeDB(); for(const dir of dirs.splice(0)) fs.rmSync(dir,{recursive:true,force:true}); });
describe('法规范围日期与选用门禁', () => {
 it('生效日包含、失效日排除，历史废止版本可推荐', () => {
  open(); file('old','2020-01-01','2022-01-01','repealed','s'); file('new','2022-01-01',undefined,'in_force','s');
  expect(previewRegulationScope('2021-12-31').entries.map(x=>x.disposition)).toEqual(['excluded','recommended']);
  const p=previewRegulationScope('2022-01-01');
  expect(p.entries.find(x=>x.fileId==='new')?.disposition).toBe('recommended');
  expect(p.entries.find(x=>x.fileId==='old')?.disposition).toBe('excluded');
  expect(()=>resolveRegulationScope({...p,fileIds:['old']})).toThrow(/依据/);
  expect(resolveRegulationScope({...p,fileIds:['old'],reason:'核查历史'}).files).toHaveLength(1);
 });
 it('含混同系列不能静默选新版，日期矛盾优先于排除', () => {
  open(); file('old',null,undefined,'superseded','s'); file('new','2022-01-01',undefined,'in_force','s');
  expect(previewRegulationScope('2023-01-01').entries.every(x=>x.disposition==='needs_confirmation')).toBe(true);
  file('conflict','2020-01-01',undefined,'in_force',undefined,'2024-01-01');
  expect(previewRegulationScope('2021-01-01').entries.find(x=>x.fileId==='conflict')?.disposition).toBe('needs_confirmation');
 });
 it('拒绝日期、未知ID、重复ID和过期目录，允许显式空范围', () => {
  open(); file('a','2020-01-01'); const p=previewRegulationScope('2024-01-01');
  expect(()=>previewRegulationScope('2023-02-29')).toThrow();
  expect(resolveRegulationScope({...p,fileIds:[]}).files).toEqual([]);
  expect(()=>resolveRegulationScope({...p,fileIds:['missing']})).toThrow();
  expect(()=>resolveRegulationScope({...p,fileIds:['a','a']})).toThrow();
  file('b','2020-01-01'); expect(()=>resolveRegulationScope({...p,fileIds:['a']})).toThrow(/变化/);
 });
 it('兼容导入日期与空日期，保留附录元数据并验证依据长度', () => {
  open(); file('a','2020年1月2日',undefined,'in_force','s','2000/1/1');
  getDB().prepare("UPDATE regulation_version_members SET expires_on='  ',document_number='文号001' WHERE file_id='a'").run();
  file('b','  ',undefined,'in_force',undefined,'');
  const p=previewRegulationScope('2024-01-01');
  expect(p.entries.find(x=>x.fileId==='a')).toMatchObject({effectiveDate:'2020-01-02',publishDate:'2000-01-01',documentNumber:'文号001',disposition:'recommended'});
  expect(p.entries.find(x=>x.fileId==='b')).toMatchObject({disposition:'needs_confirmation',effectiveDate:undefined});
  expect(()=>resolveRegulationScope({...p,fileIds:['b'],reason:'a'.repeat(1001)})).toThrow();
 });
 it('当前效力日期冲突需确认，未来计划生效仍可按日期选用', () => {
  open(); file('future','2999-01-01',undefined,'in_force','a');
  file('ended','2020-01-01','2021-01-01','in_force','b');
  file('repealed','2020-01-01','2999-01-01','repealed','c');
  file('pending','2020-01-01',undefined,'not_yet_effective','d');
  file('planned','2999-01-01',undefined,'not_yet_effective','e');
  const p=previewRegulationScope('2999-01-01');
  for(const id of ['future','ended','repealed','pending']) expect(p.entries.find(x=>x.fileId===id)?.disposition).toBe('needs_confirmation');
  expect(p.entries.find(x=>x.fileId==='planned')?.disposition).toBe('recommended');
  expect(previewRegulationScope('2024-01-01').entries.find(x=>x.fileId==='planned')?.disposition).toBe('excluded');
 });
 it('FTS与LIKE在分页及计数前按集合过滤，空集合返回零', () => {
  open(); file('a','2020-01-01'); file('b','2020-01-01');
  const insert=getDB().prepare("INSERT INTO articles(id,regulation_file_id,article_number,content) VALUES (?,?,?,'安全 emergency')");
  for(let i=0;i<8;i++) insert.run(String(i), i<6?'a':'b',String(i));
  for(const query of ['安全','emergency','']) {
   expect(searchArticles(query,{limit:1,regulationFileIds:['b']}).total).toBe(2);
   expect(searchArticles(query,{limit:1,regulationFileIds:['b']}).items[0].regulationFileId).toBe('b');
   expect(searchArticles(query,{regulationFileIds:[]}).total).toBe(0);
   expect(searchArticles(query,{regulationFileId:'a',regulationFileIds:['b']}).total).toBe(0);
  }
 });
});
