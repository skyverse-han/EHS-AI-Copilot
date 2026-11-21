import { BrowserWindow } from 'electron';
import { mkdtemp, rm, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readRiskExportSnapshot, riskLevels } from './riskExportSnapshot';

const maxRows = 5000;
const maxHtmlBytes = 4 * 1024 * 1024;
const sizeError = '风险报告过大。PDF 支持合计最多 5000 条风险、措施和排查项，打印内容最多 4 MiB。';
const hazardCategories = { energy: '能量类', material: '物质类', behavior: '行为类', environment: '环境类' };
const evaluationMethods = { lec: 'LEC 作业条件危险性评价', matrix: '风险矩阵' };
const hierarchies = { eliminate: '消除', substitute: '替代', engineering: '工程控制', administrative: '管理措施', ppe: '个人防护' };
const controlLevels = { company: '公司级', workshop: '车间级', team: '班组级', post: '岗位级' };
const frequencies = { daily: '每日', weekly: '每周', monthly: '每月', quarterly: '每季度', yearly: '每年' };

function escapeHtml(value: string | number | null | undefined): string {
  if (value == null || (typeof value === 'string' && !value.trim())) return '—';
  const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return String(value).replace(/[&<>"']/g, char => entities[char]);
}

function displayLabel(labels: Record<string, string>, value: string | null): string | null {
  return Object.hasOwn(labels, value) ? labels[value] : value;
}

function legalBasisLines(raw: string | null): string[] {
  if (!raw?.trim()) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.every(line => typeof line === 'string')) return parsed;
  } catch {
    // 历史记录可直接保存法规文本。
  }
  return [raw];
}

function field(label: string, value: string | number | null | undefined): string {
  return `<p class="field"><b>${label}</b> <span>${escapeHtml(value)}</span></p>`;
}

const styles = `
  @page { size: A4; margin: 15mm 16mm 17mm; }
  html, body { margin: 0; padding: 0; }
  body {
    color: #302621;
    font: 10.5pt/1.55 "Microsoft YaHei", "DengXian", "SimSun", sans-serif;
    overflow-wrap: anywhere;
    print-color-adjust: exact;
  }
  header { border-top: 4pt solid #b7573d; padding-top: 4mm; margin-bottom: 6mm; }
  .brand { color: #8e422e; font-weight: bold; font-size: 10pt; }
  h1 { font-size: 25pt; margin: 0 0 3mm; }
  h2, h3 { break-after: avoid; }
  h2 { font-size: 14pt; margin: 6mm 0 3mm; padding-bottom: 1mm; border-bottom: 1pt solid #bd634a; }
  h3 { font-size: 11pt; margin: 0; color: #743b2b; }
  p { margin: 1mm 0; orphans: 2; widows: 2; }
  .field span, .legal li { white-space: pre-wrap; }
  .field b { margin-right: 1mm; color: #57423a; }
  .summary { display: grid; grid-template-columns: repeat(4, 1fr); gap: 2mm; }
  .metric { background: #faf1ed; padding: 2mm 3mm; }
  .metric strong { display: block; font-size: 14pt; }
  .summary p { margin: 0; }
  .muted, .source, footer { color: #655750; font-size: 9pt; }
  .source { break-after: avoid; }
  .entry { padding: 2.5mm 0; border-bottom: .5pt solid #ddcfc8; }
  .legal { margin: 1mm 0; padding-left: 6mm; }
  footer { margin-top: 5mm; }
`;

function renderRiskPdfHtml(companyId: string): string {
  const data = readRiskExportSnapshot(companyId, { maxRows, maxTextBytes: maxHtmlBytes, errorMessage: sizeError });
  const levelCounts = { red: 0, orange: 0, yellow: 0, blue: 0 };
  let ungraded = 0;
  for (const risk of data.risks) {
    if (Object.hasOwn(levelCounts, risk.risk_level)) levelCounts[risk.risk_level]++;
    else ungraded++;
  }
  const totals: [string, number][] = [
    ['作业活动', data.activityCount], ['风险', data.risks.length],
    ['管控措施', data.controls.length], ['排查项', data.inspections.length],
  ];
  const html = [`<!doctype html>
<html lang="zh-CN"><head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>风险分级管控与隐患排查报告</title><style>${styles}</style></head><body>
<header><p class="brand">ComplianceVault 合规管理系统</p>
<h1>风险分级管控与隐患排查报告</h1>
${field('企业', data.name)}
${field('企业 ID', companyId)}
${field('生成时间', data.time)}</header>
<h2>汇总</h2>
<div class="summary">${totals.map(([label, value]) => `<p class="metric">${label}<strong>${value}</strong></p>`).join('')}</div>
<p>${Object.entries(riskLevels).map(([key, label]) => `${label} ${levelCounts[key]}`).join('　')}　未分级 ${ungraded}</p>
<p class="muted">LEC D=L×E×C。评分、矩阵参数及风险等级均取自已保存记录。</p>`];

  let htmlBytes = Buffer.byteLength(html[0], 'utf8');
  function append(fragment: string) {
    htmlBytes += Buffer.byteLength(fragment, 'utf8');
    if (htmlBytes > maxHtmlBytes) throw new Error(sizeError);
    html.push(fragment);
  }

  append('<h2>风险明细</h2>');
  if (data.risks.length === 0) append('<p>暂无风险记录。</p>');
  for (const risk of data.risks) {
    const legal = legalBasisLines(risk.legal_basis);
    append(`<article class="entry">
<h3>${escapeHtml(risk.hazard_source)}</h3>
<p class="source">风险 ID ${escapeHtml(risk.id)} · 活动 ID ${escapeHtml(risk.activity_id)}</p>
${field('作业活动', risk.activity_name)}
${field('危险源类别', displayLabel(hazardCategories, risk.hazard_category))}
${field('事故类型', risk.accident_type)}
${field('评价方法', displayLabel(evaluationMethods, risk.eval_method))}
${field('风险等级', displayLabel(riskLevels, risk.risk_level) ?? '未分级')}
<p><b>LEC</b>　L ${escapeHtml(risk.lec_l)}　E ${escapeHtml(risk.lec_e)}　C ${escapeHtml(risk.lec_c)}　D ${escapeHtml(risk.lec_d)}</p>
${field('矩阵可能性', risk.matrix_likelihood)}
${field('矩阵严重性', risk.matrix_severity)}
${field('矩阵等级', risk.matrix_level)}
${legal.length ? `<p><b>法规依据</b></p><ul class="legal">${legal.map(line => `<li>${escapeHtml(line)}</li>`).join('')}</ul>` : field('法规依据', null)}
</article>`);
  }

  append('<h2>管控措施</h2>');
  if (data.controls.length === 0) append('<p>暂无管控措施。</p>');
  const risksById = new Map(data.risks.map(risk => [risk.id, risk] as const));
  for (const control of data.controls) {
    const risk = risksById.get(control.risk_item_id)!;
    append(`<article class="entry">
<h3>措施 ID ${escapeHtml(control.id)}</h3>
<p class="source">风险 ID ${escapeHtml(risk.id)} · 活动 ID ${escapeHtml(risk.activity_id)}</p>
${field('作业活动', risk.activity_name)}
${field('危险源', risk.hazard_source)}
${field('措施内容', control.content)}
${field('控制层级', displayLabel(hierarchies, control.hierarchy))}
${field('管控层级', displayLabel(controlLevels, control.control_level))}
${field('责任岗位', control.responsible_role)}
</article>`);
  }

  append('<h2>隐患排查模板</h2>');
  if (data.inspections.length === 0) append('<p>暂无隐患排查项。</p>');
  for (const item of data.inspections) {
    append(`<article class="entry">
<h3>排查项 ID ${escapeHtml(item.id)}</h3>
<p class="source">风险 ID ${escapeHtml(item.risk_item_id)} · 活动 ID ${escapeHtml(item.activity_id)}</p>
${field('作业活动', item.activity_name)}
${field('危险源', item.hazard_source)}
${field('检查内容', item.content)}
${field('检查标准', item.standard)}
${field('检查方式', item.method)}
${field('频次', displayLabel(frequencies, item.frequency))}
${field('管控层级', displayLabel(controlLevels, item.control_level))}
${field('责任岗位', item.responsible_role)}
</article>`);
  }
  append('<footer>ComplianceVault 合规管理系统 · 本报告仅供内部参考</footer></body></html>');
  return html.join('');
}

export async function generateRiskPdf(companyId: string, signal?: AbortSignal): Promise<Buffer> {
  signal?.throwIfAborted();
  const html = renderRiskPdfHtml(companyId);
  const directory = await mkdtemp(path.join(tmpdir(), 'compliance-vault-risk-pdf-'));
  const htmlPath = path.join(directory, 'report.html');
  let printWindow: BrowserWindow | undefined;
  let timeout: ReturnType<typeof setTimeout>;
  let abort: () => void;
  try {
    signal?.throwIfAborted();
    // 本地文件避免大报告超出 Chromium 的 data: URL 长度限制。
    await writeFile(htmlPath, html, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    signal?.throwIfAborted();
    printWindow = new BrowserWindow({
      show: false,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        javascript: false,
        webviewTag: false,
      },
    });
    printWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    printWindow.webContents.on('will-navigate', event => event.preventDefault());
    signal?.throwIfAborted();
    const interrupted = new Promise<never>((_, reject) => {
      abort = () => reject(signal.reason);
      signal?.addEventListener('abort', abort, { once: true });
      timeout = setTimeout(() => reject(new Error('风险报告 PDF 生成超时')), 60_000);
    });
    await Promise.race([printWindow.loadFile(htmlPath), interrupted]);
    signal?.throwIfAborted();
    const pdf = await Promise.race([printWindow.webContents.printToPDF({
      pageSize: 'A4',
      preferCSSPageSize: true,
      printBackground: true,
    }), interrupted]);
    signal?.throwIfAborted();
    if (!Buffer.isBuffer(pdf) || pdf.length <= 5 || pdf.subarray(0, 5).toString('ascii') !== '%PDF-') {
      throw new Error('未生成有效的风险报告 PDF');
    }
    return pdf;
  } finally {
    clearTimeout(timeout);
    if (abort) signal?.removeEventListener('abort', abort);
    try {
      if (printWindow && !printWindow.isDestroyed()) printWindow.destroy();
    } finally {
      await rm(htmlPath, { force: true });
      await rmdir(directory);
    }
  }
}
