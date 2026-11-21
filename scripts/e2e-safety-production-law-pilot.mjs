import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {mkdir,mkdtemp,realpath,readFile,writeFile,rm} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron as electron} from 'playwright';
const require=createRequire(import.meta.url), root=path.resolve(import.meta.dirname,'..');
const base=path.join(root,'artifacts/safety-production-law-pilot-20261120');
const reviewedMode = process.argv.includes('--reviewed');
const verifyDirect = process.argv.includes('--verify-direct');
assert(!(reviewedMode && verifyDirect), '只能使用一种试用模式');
const verified = (reviewedMode || verifyDirect) ? JSON.parse(await readFile(path.join(base, 'verified-clauses.json'), 'utf8')) : null;
const verifiedPages = verifyDirect ? JSON.parse(await readFile(path.join(base, 'verified-page-ranges.json'), 'utf8')) : null;
const out=path.join(base,(reviewedMode ? 'reviewed-' : verifyDirect ? 'direct-' : 'run-')+new Date().toISOString().replace(/[:.]/g,'-'));
const temp=await mkdtemp(path.join(await realpath(tmpdir()),'compliancevault-law-pilot-'));
const userData=path.join(temp,'userData'), start=Date.now();
const evidence={steps:[],pageErrors:[],warnings:[],drafts:{},runtime:{userData},reviewedMode,verifyDirect,
  notes:[reviewedMode ? '演练企业。将与两份 PDF 核对的条款写入核对稿，再通过界面确认入库。' : '演练企业。使用系统直接解析的正文观察效果。']};
let app,page;
const button=n=>page.getByRole('button',{name:n,exact:typeof n==='string'});
async function call(method,...args){const r=await page.evaluate(({method,args})=>window.electronAPI[method](...args),{method,args});assert(r?.success,method+': '+JSON.stringify(r));return r.data;}
async function save(name,data){await writeFile(path.join(out,name),JSON.stringify(data,null,2));}
function step(s){evidence.steps.push({text:s,elapsedMs:Date.now()-start});console.log(s);}
const compact = text => text.normalize('NFKC').replace(/\s+/gu, '');
function checkDirectDraft(year, parsed) {
  const expected = verified[year].clauses;
  const checkpoint = parsed.checkpoints.find(item => item.stage === 'parsed-document-v1' && item.completed)?.value;
  assert(checkpoint, '自动导入缺少规范化全文检查点');
  const problems = [];
  const clauses = parsed.draft.clauses;
  if (clauses.length !== expected.length) problems.push({ expected: expected.length, actual: clauses.length });
  clauses.forEach((clause, index) => {
    const number = compact(clause.articleNumber);
    const reference = expected[index];
    if (!reference || number !== reference.articleNumber || compact(clause.content) !== compact(reference.content)) {
      const actual = compact(clause.content);
      const expectedContent = reference ? compact(reference.content) : '';
      let differenceAt = 0;
      while (differenceAt < actual.length && differenceAt < expectedContent.length && actual[differenceAt] === expectedContent[differenceAt]) differenceAt++;
      problems.push({ number, expectedNumber: reference?.articleNumber, differenceAt,
        actual: actual.slice(differenceAt, differenceAt + 30), expected: expectedContent.slice(differenceAt, differenceAt + 30) });
    }
    const anchor = clause.sourceAnchor;
    const span = anchor && compact(checkpoint.normalizedText.slice(anchor.textStart, anchor.textEnd));
    const pages = verifiedPages[year][number];
    if (anchor?.kind !== 'pdf' || !pages || anchor.pageStart !== pages[0] || anchor.pageEnd !== pages[1]
        || span !== number + compact(clause.content)) {
      problems.push({ number, anchor, expectedPages: pages, matchesText: span === number + compact(clause.content) });
    }
  });
  return problems;
}
try{
await mkdir(userData,{recursive:true});await mkdir(out,{recursive:true});
app=await electron.launch({executablePath:require('electron'),args:[path.join(root,'scripts/e2e-entry.cjs')],env:{...process.env,NODE_ENV:'test',COMPLIANCE_VAULT_TEST_MODE:'1',COMPLIANCE_VAULT_TEST_USER_DATA:userData,COMPLIANCE_VAULT_E2E_DIALOG_QUEUE:''}});
assert.equal(await realpath(await app.evaluate(({app})=>app.getPath('userData'))),await realpath(userData));
page=await app.firstWindow();page.setDefaultTimeout(18000);page.on('pageerror',e=>evidence.pageErrors.push(e.message));page.on('console',m=>{if(['warning','error'].includes(m.type()))evidence.warnings.push(m.text());});
await page.getByPlaceholder('如：XX科技有限公司').fill('安全生产法版本试用演练制造企业');await page.locator('#wizard-industry').selectOption('制造业');await button('开始使用').click();
const open=()=>button(/^导入任务与法规搜索(?: \d+)?$/).click();
const records=[];
for(const [year,publish,effective,url] of [['2021','2021-06-10','2021-09-01','https://sjfg.samr.gov.cn/law/file/pdf/3235243/1663325003916.pdf'],['2026','2026-11-06','2026-11-06','https://www.nirp.cn/fswsfgbz/fg/fl/202611/P020261118556976283242.pdf']]){
await open();const workspace=page.getByRole('dialog',{name:'文档导入与法规检索'});
await workspace.locator('input[type="file"][accept=".pdf,.docx"]').setInputFiles(path.join(base,year+'.pdf'));
await page.waitForFunction(async name=>(await window.electronAPI.getDocumentImports()).data?.some(j=>j.fileName===name&&['needs_review','failed'].includes(j.status)),year+'.pdf',{timeout:180000});
const job=(await call('getDocumentImports')).find(j=>j.fileName===year+'.pdf');await page.waitForFunction(async id=>{const j=(await window.electronAPI.getDocumentImport(id)).data;return j?.status==='needs_review'&&j.draft?.clauses?.length>0;},job.id,{timeout:180000});let parsed;for(let attempt=0;attempt<180;attempt++){parsed=await call('getDocumentImport',job.id);if(parsed.status==='needs_review'&&parsed.draft?.clauses?.length)break;await new Promise(r=>setTimeout(r,1000));}assert.equal(parsed.status,'needs_review');
await save('draft-'+year+'.json',{metadata:parsed.draft.metadata,clauseCount:parsed.draft.clauses.length,clauses:parsed.draft.clauses.map(c=>({id:c.id,articleNumber:c.articleNumber,sourceAnchor:c.sourceAnchor,length:c.content.length,excerpt:c.content.slice(0,160),...(c.articleNumber.replace(/\s/g,'')==='第八条'?{content:c.content}:{})}))});
evidence.drafts[year]={metadata:parsed.draft.metadata,count:parsed.draft.clauses.length};
if (verified) {
  const originalHash = createHash('sha256').update(await readFile(path.join(base, year + '.pdf'))).digest('hex');
  assert.equal(originalHash, verified[year].sha256);
  assert.equal(parsed.sourceHash, originalHash);
}
if (verifyDirect) {
  const problems = checkDirectDraft(year, parsed);
  await save('direct-diagnostics-' + year + '.json', problems);
  evidence.drafts[year].mismatches = problems.length;
  assert.equal(problems.length, 0, year + ' 正文或定位不符合基准，请查看直接导入诊断');
  step(year + ' 自动草稿的 119 条正文、偏移与原页范围符合独立基准');
}
if (reviewedMode) {
  const clauses = verified[year].clauses.map(clause => ({ ...clause, id: randomUUID() }));
  await call('saveDocumentDraft', { id: job.id, attempt: parsed.attempt, draft: {
    metadata: parsed.draft.metadata,
    parserVersion: parsed.draft.parserVersion,
    clauses,
    warnings: ['核对对照稿采用原 PDF 的独立文本提取，清除版式差异并重建法定条号。原始自动定位未用于重建条款。'],
  } });
  step(year + ' 写入核对后的 119 条草稿，保留原始 PDF');
}
await workspace.locator('aside article').filter({hasText:year+'.pdf'}).getByRole('button',{name:'继续核对'}).click();
if (verifyDirect) {
  await workspace.getByRole('button', { name: '#8 · 有来源定位', exact: true }).click();
  await workspace.locator('canvas[aria-label="PDF 第 3 页"]').waitFor();
}
for(const [placeholder,value] of [['法规名称 *','中华人民共和国安全生产法'],['发布机构','全国人民代表大会常务委员会'],['发布日期',publish],['生效日期',effective],['来源 URL',url]])await page.getByPlaceholder(placeholder,{exact:true}).fill(value);
await button('保存核对稿').click();await page.screenshot({path:path.join(out,'review-'+year+'.png')});
await button('确认入库').click();await page.getByRole('dialog',{name:'确认加入法规库？'}).getByRole('button',{name:'确认入库'}).click();
await page.waitForFunction(async id=>(await window.electronAPI.getDocumentImport(id)).data?.status==='completed',job.id);
const completed=await call('getDocumentImport',job.id), articles=await call('getArticles',completed.regulationFileId);records.push({year,fileId:completed.regulationFileId,articles});
if (verified) assert.equal(articles.length, 119);
if (verifyDirect) {
  assert.deepEqual(articles.map(article => [article.articleNumber, article.content, article.sourceAnchor]),
    parsed.draft.clauses.map(clause => [clause.articleNumber, clause.content, clause.sourceAnchor]));
}
await save('articles-'+year+'.json',articles);await workspace.waitFor({state:'hidden'});step(year+' PDF 实际上传并核对入库 '+articles.length+'条');
}
await open();await button('法规版本').click();await page.getByRole('combobox',{name:/^旧版法规/}).selectOption(records[0].fileId);await page.getByRole('combobox',{name:/^新版法规/}).selectOption(records[1].fileId);
await page.getByLabel('旧版标签（可选）').fill('2021版');await page.getByLabel('新版标签（可选）').fill('2026版');await button('关联版本').click();
await page.getByLabel('差异列表').waitFor();const overview=await call('getRegulationVersionOverview'),comparison=overview.comparisons[0],detail=await call('getRegulationVersionComparison',comparison.id);evidence.comparison=detail;await save('comparison.json',detail);
for(const [i,status,expires,number] of [[0,'superseded','2026-11-06','中华人民共和国主席令第八十八号'],[1,'in_force',undefined,'中华人民共和国主席令第九十号']])await call('updateRegulationVersionMetadata',{fileId:records[i].fileId,label:records[i].year+'版',legalStatus:status,expiresOn:expires,documentNumber:number,jurisdiction:'中央'});
const eighth=detail.changes.find(c=>c.articleNumber.replace(/\s/g,'')==='第八条');assert(eighth,'第八条差异未识别');
if (verified) {
  assert.equal(comparison.unchangedCount, 118);
  assert.equal(detail.changes.length, 1);
  assert.equal(eighth.kind, 'changed');
}
const eighthDetail=await call('getRegulationVersionChange',eighth.id);await save('article-eight-comparison.json',eighthDetail);
assert(eighthDetail.before.some(a=>a.content.replace(/\s/g,'').includes('应当根据国民经济和社会发展规划')));assert(eighthDetail.after.some(a=>a.content.replace(/\s/g,'').includes('应当将安全生产工作纳入')));
await page.getByLabel('差异列表').getByRole('button').filter({hasText:'第八条'}).click();
await page.getByLabel('复核说明').fill(verified
  ? '按全国人大常委会修改决定及两份原件核对，仅第八条第一款修改，涉及政府安全生产规划职责。'
  : '演练复核：修法主题为第八条第一款政府规划职责。自动提取正文含邻条碎片、页脚及漏字，保留待评价状态。');
await button('标记已复核').click();await page.getByLabel('复核记录').getByRole('status').filter({hasText:'已复核'}).waitFor();await page.screenshot({path:path.join(out,'article-eight-reviewed.png')});
const a8=records[1].articles.find(a=>a.articleNumber.replace(/\s/g,'')==='第八条');assert(a8);
if (verified) {
  await call('updateArticleStatus', a8.id, 'not_applicable', 'manual');
  await call('updateArticleNote', a8.id, '演练评价：该条规定政府规划及有关部门职责，本演练制造企业不属于该条直接责任主体。其余企业义务有待独立审查。');
} else {
  await call('updateArticleNote',a8.id,'演练备注：已辨识修法主题，自动提取正文仍待与原件核对。');
}
evidence.articleEight=await call('getArticles',records[1].fileId).then(a=>a.find(x=>x.id===a8.id));
step(verified ? '验证 118 条相同，仅第八条修改。制造企业演练标记第八条不涉及。'
  : '关联版本并复核第八条政府职责主题。因正文解析污染，所有条款保持未判定。');
await button('打开新版条款').click();await button('合规报告').click();
for(const day of ['2026-11-05','2026-11-20']){
await button('生成企业整体报告').click();const scope=page.getByRole('dialog',{name:/选择法规依据/});await scope.getByLabel('法规依据日期').fill(day);
const preview=await call('previewRegulationScope',day);await save('scope-'+day+'.json',preview);await page.screenshot({path:path.join(out,'scope-'+day+'.png')});
await scope.getByRole('button',{name:'确认范围并继续'}).click();await page.waitForFunction(async day=>(await window.electronAPI.getReports()).data?.some(r=>r.content.includes('法规依据截至日期：'+day)),day);
const report=(await call('getReports')).find(r=>r.content.includes('法规依据截至日期：'+day));const local=path.join(userData,day+'.md');await call('exportReport',report.id,local);const content=await readFile(local,'utf8');assert.equal(content,report.content);await writeFile(path.join(out,'report-'+day+'.md'),content);
const expected=day==='2026-11-05'?0:1;assert(content.includes(records[expected].fileId));assert(!content.includes(records[1-expected].fileId));step(day+' 界面按日期选版、导出 Markdown 通过');
if (verified && expected === 1) assert.match(content, /不涉及：1 项；未判定：118 项/);
}
await page.screenshot({path:path.join(out,'report-final.png')});await save('version-overview-final.json',await call('getRegulationVersionOverview'));evidence.success=true;
}catch(error){evidence.failure=String(error.stack??error);console.error(evidence.failure);process.exitCode=1;if(page&&!page.isClosed()){await page.screenshot({path:path.join(out,'failure.png')}).catch(()=>{});await writeFile(path.join(out,'failure-ui.txt'),await page.locator('body').innerText()).catch(()=>{});}}
finally{evidence.elapsedMs=Date.now()-start;evidence.mainLog=await readFile(path.join(userData,'logs/main.log'),'utf8').then(x=>x.slice(-12000),()=>null);if(app)await app.close();await save('result.json',evidence);console.log('EVIDENCE',out);assert(path.basename(temp).startsWith('compliancevault-law-pilot-'));assert.equal(path.dirname(await realpath(temp)),await realpath(tmpdir()));await rm(temp,{recursive:true,force:true,maxRetries:3});}




