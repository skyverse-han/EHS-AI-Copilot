const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

function assertTempChild(candidate, label) {
  if (!candidate) throw new Error(`${label} is required`);
  const resolved = path.resolve(candidate);
  const relative = path.relative(path.resolve(os.tmpdir()), resolved);
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error(`${label} must be inside os.tmpdir(): ${resolved}`);
  }
  return resolved;
}

const userData = assertTempChild(process.env.COMPLIANCE_VAULT_PDF_USER_DATA, 'COMPLIANCE_VAULT_PDF_USER_DATA');
const outputPath = assertTempChild(process.env.COMPLIANCE_VAULT_PDF_OUTPUT, 'COMPLIANCE_VAULT_PDF_OUTPUT');
const tempRoot = assertTempChild(process.env.COMPLIANCE_VAULT_E2E_ROOT, 'COMPLIANCE_VAULT_E2E_ROOT');
if (!path.relative(tempRoot, outputPath) || path.relative(tempRoot, outputPath).startsWith(`..${path.sep}`)) {
  throw new Error('PDF output must be inside the isolated E2E root');
}

app.setPath('userData', userData);

const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>ComplianceVault 离线解析验收法规</title>
<style>
  @page { size: A4; margin: 12mm; }
  html, body { margin: 0; padding: 0; font-family: Arial, "Microsoft YaHei", sans-serif; color: #111; }
  .page { box-sizing: border-box; height: 245mm; page-break-after: always; break-after: page; }
  .page:last-child { page-break-after: auto; break-after: auto; }
  h1 { font-size: 20pt; margin: 0 0 18mm; }
  p { font-size: 13pt; line-height: 1.8; }
</style>
</head>
<body>
  <section class="page">
    <h1>ComplianceVault 示例安全生产法规</h1>
    <p>第一章 总则</p>
    <p>第1条 企业应当建立安全生产责任制度，明确各岗位的安全职责，并保存检查记录。</p>
    <p>第2条 企业应当按月核验安全生产责任制度的执行情况，并记录整改结果。</p>
    <p>本页来源内容用于验证真实 PDF 文本提取和页码定位。</p>
  </section>
  <section class="page">
    <h1>ComplianceVault 示例安全生产法规（续）</h1>
    <p>第二章 现场管理</p>
    <p>第3条 企业应当定期检查应急照明设施，发现隐患后及时记录、整改并复核。</p>
    <p>第二页中文内容用于验证本地 PDF.js 预览和来源页索引。</p>
  </section>
</body>
</html>`;

app.whenReady().then(async () => {
  if (path.resolve(app.getPath('userData')) !== userData) throw new Error('PDF helper userData isolation failed');
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const window = new BrowserWindow({ show: false, width: 900, height: 700, webPreferences: { sandbox: true } });
  try {
    await window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    await window.webContents.executeJavaScript('document.fonts.ready.then(() => new Promise(resolve => setTimeout(resolve, 200)))');
    const bytes = await window.webContents.printToPDF({
      printBackground: true,
      pageSize: 'A4',
      margins: { top: 0.4, bottom: 0.4, left: 0.4, right: 0.4 },
    });
    fs.writeFileSync(outputPath, bytes);
    console.log(JSON.stringify({ outputPath, byteLength: bytes.length, userData: app.getPath('userData') }));
  } finally {
    window.destroy();
    app.quit();
  }
}).catch(error => {
  console.error(error && error.stack ? error.stack : error);
  app.exit(1);
});
