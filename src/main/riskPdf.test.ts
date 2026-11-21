import { BrowserWindow } from 'electron';
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closeDB, getDB } from '../db/database';
import { initDatabase } from '../db/init';
import { generateRiskPdf } from './riskPdf';
import { companySessionGate } from './sessionGate';

vi.mock('electron', () => ({ BrowserWindow: vi.fn() }));
vi.mock('./configManager', () => ({
  getActiveCompany: () => ({ id: 'company-a', name: '测试企业甲 <研发>' }),
}));

const companyId = 'company-a';
const pdf = Buffer.from('%PDF-1.7\n');
const printWindow = {
  loadFile: vi.fn<(file: string) => Promise<void>>(),
  isDestroyed: vi.fn(),
  destroy: vi.fn(),
  webContents: {
    setWindowOpenHandler: vi.fn(),
    on: vi.fn(),
    printToPDF: vi.fn<() => Promise<Buffer>>(),
  },
};
let directory: string;
let html: string;

beforeEach(async () => {
  vi.resetAllMocks();
  vi.mocked(BrowserWindow).mockImplementation(function () {
    return printWindow as unknown as BrowserWindow;
  });
  printWindow.loadFile.mockImplementation(async file => { html = await readFile(file, 'utf8'); });
  printWindow.webContents.printToPDF.mockResolvedValue(pdf);
  html = '';
  directory = await mkdtemp(path.join(tmpdir(), 'risk-pdf-test-'));
  initDatabase(directory);
  companySessionGate.initialize(companyId, 1);
});

afterEach(async () => {
  companySessionGate.initialize(null);
  closeDB();
  await rm(directory, { recursive: true, force: true });
});

function seed() {
  getDB().exec(`
    INSERT INTO companies (id, name, created_at, updated_at)
    VALUES ('company-a', '测试企业甲', 1, 1), ('company-b', '测试企业乙', 1, 1);
    INSERT INTO dp_activities (id, company_id, name, activity_type)
    VALUES (1, 'company-a', '设备巡检', 'regular'), (2, 'company-a', '紧急维修', 'emergency'),
           (3, 'company-b', '他企业活动', 'regular'), (4, 'company-a', '待辨识活动', 'regular');
    INSERT INTO dp_risk_items (id, activity_id, company_id, hazard_source, hazard_category, accident_type,
                               eval_method, lec_l, lec_e, lec_c, lec_d, risk_level, legal_basis,
                               matrix_likelihood, matrix_severity, matrix_level)
    VALUES (10, 1, 'company-a', '高温<img src="https://example.invalid">', 'energy', '灼伤', 'lec',
            0, 2, 4, 0, 'blue', '旧规程 & <script>示例</script>', NULL, NULL, NULL),
           (20, 2, 'company-a', '带电部件', 'energy', '触电', 'matrix',
            NULL, NULL, NULL, NULL, 'red', '["依据一","依据二"]', '可能', '严重', '高'),
           (30, 3, 'company-b', '他企业风险', 'material', '中毒', 'lec',
            1, 2, 3, 6, 'orange', NULL, NULL, NULL, NULL),
           (40, 3, 'company-a', '跨企业关联风险', 'energy', '灼伤', 'lec',
            1, 2, 3, 6, 'yellow', NULL, NULL, NULL, NULL);
    INSERT INTO dp_control_measures (id, risk_item_id, hierarchy, control_level, content, responsible_role)
    VALUES (100, 10, 'engineering', 'post', '设置隔离', '巡检员'),
           (102, 30, 'engineering', 'post', '他企业措施', '他企业岗位');
    INSERT INTO dp_inspection_items (id, risk_item_id, company_id, frequency, control_level, content, standard, method, responsible_role)
    VALUES (200, 10, 'company-a', 'daily', 'post', '检查隔离', '完整', '目视', '巡检员'),
           (201, 20, 'company-a', 'monthly', 'team', '检查断电', '无电压', '实测', '电工'),
           (202, 30, 'company-b', 'weekly', 'post', '他企业排查项', '正常', NULL, NULL),
           (203, 30, 'company-a', 'daily', 'post', '跨企业关联排查项', '正常', NULL, NULL);
  `);
}

async function expectPrintCleanup() {
  expect(printWindow.destroy).toHaveBeenCalledTimes(1);
  const [file] = printWindow.loadFile.mock.calls[0];
  await expect(access(path.dirname(file))).rejects.toMatchObject({ code: 'ENOENT' });
}

describe('风险 PDF 数据与打印生命周期', () => {
  it('从整库输出企业内的风险、措施和排查项，保留历史依据和零分', async () => {
    seed();
    await expect(generateRiskPdf(companyId)).resolves.toEqual(pdf);

    const doc = new DOMParser().parseFromString(html, 'text/html');
    expect(Array.from(doc.querySelectorAll('.metric'), node => node.textContent)).toEqual([
      '作业活动3', '风险2', '管控措施1', '排查项2',
    ]);
    expect(doc.body.textContent).toContain('重大风险 1　较大风险 0　一般风险 0　低风险 1　未分级 0');
    expect(doc.body.textContent).toContain('LEC　L 0　E 2　C 4　D 0');
    expect(Array.from(doc.querySelectorAll('li'), node => node.textContent)).toEqual([
      '旧规程 & <script>示例</script>', '依据一', '依据二',
    ]);
    expect(doc.body.textContent).toContain('测试企业甲 <研发>');
    expect(doc.body.textContent).toContain('风险 ID 20 · 活动 ID 2');
    expect(doc.body.textContent).toContain('矩阵严重性 严重');
    expect(doc.body.textContent).toContain('措施 ID 100');
    expect(doc.body.textContent).toContain('责任岗位 巡检员');
    expect(doc.body.textContent).toContain('排查项 ID 201');
    expect(doc.body.textContent).toContain('责任岗位 电工');
    expect(doc.body.textContent).not.toMatch(/他企业|跨企业/);
    expect(doc.querySelector('img, script, iframe, link')).toBeNull();
    expect(doc.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content'))
      .toContain("default-src 'none'");

    expect(BrowserWindow).toHaveBeenCalledWith({
      show: false,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false, webviewTag: false },
    });
    expect(printWindow.webContents.setWindowOpenHandler.mock.calls[0][0]()).toEqual({ action: 'deny' });
    const preventDefault = vi.fn();
    printWindow.webContents.on.mock.calls[0][1]({ preventDefault });
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(printWindow.webContents.printToPDF).toHaveBeenCalledWith({
      pageSize: 'A4', preferCSSPageSize: true, printBackground: true,
    });
    await expectPrintCleanup();
  });

  it('空库呈现零值并拒绝异企会话', async () => {
    await expect(generateRiskPdf('company-b')).rejects.toThrow('企业会话已改变');
    expect(BrowserWindow).not.toHaveBeenCalled();
    await generateRiskPdf(companyId);
    expect(html).toContain('作业活动<strong>0</strong>');
    expect(html).toContain('风险<strong>0</strong>');
    expect(html).toContain('管控措施<strong>0</strong>');
    expect(html).toContain('排查项<strong>0</strong>');
    expect(html).toContain('暂无风险记录');
    await expectPrintCleanup();
  });

  it('独立限制行数、快照的文本大小和转义后的 HTML 大小', async () => {
    seed();
    getDB().exec(`
      WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n + 1 FROM seq WHERE n < 5001)
      INSERT INTO dp_control_measures (risk_item_id, hierarchy, control_level, content)
      SELECT 10, 'engineering', 'post', '设置隔离' FROM seq;
    `);
    await expect(generateRiskPdf(companyId)).rejects.toThrow('最多 5000 条');
    getDB().exec('DELETE FROM dp_control_measures');
    const update = getDB().prepare('UPDATE dp_risk_items SET legal_basis = ? WHERE id = 10');
    update.run('x'.repeat(4 * 1024 * 1024 + 1));
    await expect(generateRiskPdf(companyId)).rejects.toThrow('最多 4 MiB');
    update.run('&'.repeat(1024 * 1024));
    await expect(generateRiskPdf(companyId)).rejects.toThrow('最多 4 MiB');
    expect(BrowserWindow).not.toHaveBeenCalled();

    update.run('x'.repeat(2 * 1024 * 1024));
    await expect(generateRiskPdf(companyId)).resolves.toEqual(pdf);
    expect(Buffer.byteLength(html)).toBeGreaterThan(2 * 1024 * 1024);
    await expectPrintCleanup();
  });

  it.each(['load', 'print', 'invalid'] as const)('处理 %s 失败并清理临时文件与窗口', async stage => {
    if (stage === 'load') printWindow.loadFile.mockRejectedValue(new Error('加载失败'));
    if (stage === 'print') printWindow.webContents.printToPDF.mockRejectedValue(new Error('打印失败'));
    if (stage === 'invalid') printWindow.webContents.printToPDF.mockResolvedValue(Buffer.from('invalid'));
    await expect(generateRiskPdf(companyId)).rejects.toThrow();
    if (stage === 'load') expect(printWindow.webContents.printToPDF).not.toHaveBeenCalled();
    await expectPrintCleanup();
  });

  it.each(['load', 'print'] as const)('取消未完成的 %s 并清理临时文件与窗口', async stage => {
    const controller = new AbortController();
    const error = new Error('已取消导出');
    let start: () => void;
    const started = new Promise<void>(resolve => { start = resolve; });
    function pending<T>(): Promise<T> {
      start();
      return new Promise<T>(() => {});
    }
    if (stage === 'load') printWindow.loadFile.mockImplementation(pending);
    else printWindow.webContents.printToPDF.mockImplementation(pending);

    const outcome = expect(generateRiskPdf(companyId, controller.signal)).rejects.toBe(error);
    await started;
    controller.abort(error);
    await outcome;
    if (stage === 'load') expect(printWindow.webContents.printToPDF).not.toHaveBeenCalled();
    await expectPrintCleanup();
  });

  it('已取消的请求在读取企业前退出', async () => {
    const error = new Error('已取消导出');
    await expect(generateRiskPdf('company-b', AbortSignal.abort(error))).rejects.toBe(error);
    expect(BrowserWindow).not.toHaveBeenCalled();
  });

  it('打印超时后关闭窗口并删除临时文件', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      let start: () => void;
      const started = new Promise<void>(resolve => { start = resolve; });
      printWindow.webContents.printToPDF.mockImplementation(() => {
        start();
        return new Promise<Buffer>(() => {});
      });
      const outcome = expect(generateRiskPdf(companyId)).rejects.toThrow('PDF 生成超时');
      await started;
      await vi.advanceTimersByTimeAsync(60_000);
      await outcome;
      await expectPrintCleanup();
    } finally {
      vi.useRealTimers();
    }
  });
});
