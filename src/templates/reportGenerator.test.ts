import { describe, expect, it } from 'vitest';
import { generateEnterpriseReport, generateSingleRegulationReport } from './reportGenerator';
import type { RegulationArticle, RegulationFile, EnterpriseInfo } from '../types';

const regulation = { id: 'reg', regulationName: '测试法规', categoryName: '安全类', complianceRate: 100, articleCount: 999 } as RegulationFile;
const enterprise = { name: '测试企业', industry: '制造业' } as EnterpriseInfo;
function article(state: RegulationArticle['isCompliant'], id = 'a'): RegulationArticle {
  return { id, regulationFileId: 'reg', articleNumber: `条款${id}`, title: '', content: '要求', isCompliant: state, judgmentMethod: 'manual' } as RegulationArticle;
}
const generators = [
  ['单法规', (rows: RegulationArticle[], orders?: Parameters<typeof generateSingleRegulationReport>[4]) => generateSingleRegulationReport(regulation, rows, enterprise, undefined, orders)],
  ['企业', (rows: RegulationArticle[], orders?: Parameters<typeof generateEnterpriseReport>[4]) => generateEnterpriseReport([regulation], rows, enterprise, undefined, orders)],
] as const;

for (const [name, generate] of generators) describe(name, () => {
  it.each([
    [[], '暂无条款数据', 'N/A'],
    [[article('not_applicable')], '全部条款均不适用', 'N/A'],
    [[article(null)], '全部条款未判定', '0.0%'],
    [[article(true)], '本次纳入且适用的条款评价记录均为合规', '100.0%'],
    [[article(true), article(null, 'b')], '尚有 1 项未判定', '50.0%'],
    [[article(false), article(null, 'b')], '已确认 1 项不合规', '0.0%'],
    [[article(true), article(false, 'b'), article('not_applicable', 'c'), article(null, 'd')], '已确认 1 项不合规', '33.3%'],
  ])('按四态形成结论 %#', (rows, conclusion, rate) => {
    const report = generate(rows as RegulationArticle[]);
    expect(report).toContain(conclusion);
    expect(report).toContain(rate);
    expect(report).not.toMatch(/完全合规|存在重大不合规风险|未发现实质性违规事件|已录入系统并完成合规性判定|无需整改|各项条款均符合要求/);
  });
  it('分别报告覆盖率和合规率，未判定保持在合规率分母', () => {
    const report = generate([article(true), article(false, 'b'), article('not_applicable', 'c'), article(null, 'd')]);
    expect(report).toContain('评价覆盖率：75.0%（已评价 3 项 / 总条款 4 项');
    expect(report).toContain('合规率：33.3%（合规 1 项 / 适用口径 3 项，分母包含未判定条款）');
    expect(report).toContain('条款d（ID d）：补充资料并完成人工评价');
    expect(report).toContain('待跟进：尚无关联整改工单');
  });
  it('只从真实工单输出整改状态', () => {
    const rows = [article(false)];
    const report = generate(rows, { a: [{ id: 'order-1', title: '整改任务', status: 'in_progress' }] });
    expect(report).toContain('整改工单 order-1：整改任务（状态：整改中）');
    expect(report).not.toContain('尚无关联整改工单');
    expect(generate(rows)).not.toContain('状态：in_progress');
  });
});

it('企业分类和法规行使用传入条款而非过时的文件统计', () => {
  const report = generateEnterpriseReport([regulation], [article(null)], enterprise)
    .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '');
  expect(report).toContain('| 安全类 | 测试法规 | 全部条款未判定，尚不能形成合规结论 |');
  expect(report).toContain('| 测试法规 | - | - | 1 | 0.0% |');
  expect(report).not.toContain(String(regulation.articleCount));
  expect(report).not.toContain('红灯');
});
