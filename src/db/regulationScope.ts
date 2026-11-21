import { createHash } from 'node:crypto';
import { getDB, getDBPath } from './database';
import { isRegulationScopeDate, regulationScopeInputSchema, type RegulationScopeEntry,
  type RegulationScopePreview, type RegulationScopeSnapshot } from '../contracts/regulationScope';

export class RegulationScopeError extends Error {
  constructor(readonly code: 'INVALID_PARAMS' | 'CONFIRMATION_REQUIRED', message: string) { super(message); }
}
type Row = Omit<RegulationScopeEntry, 'disposition' | 'explanation'>;
// Imported spreadsheets and document review accept free-form metadata dates.
// Normalize only complete, unambiguous calendar representations.
function normalizeDate(value: string | undefined): string | undefined {
  const text = value?.trim();
  if (!text) return undefined;
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text)
    || /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(text)
    || /^(\d{4})年(\d{1,2})月(\d{1,2})日$/.exec(text);
  if (!match) return text;
  const canonical = `${match[1]}-${match[2].padStart(2, '0')}-${match[3].padStart(2, '0')}`;
  return isRegulationScopeDate(canonical) ? canonical : text;
}
function today(): string {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}
function classify(row: Row, asOf: string, currentDay: string): RegulationScopeEntry {
  const entry = { ...row, effectiveDate: normalizeDate(row.effectiveDate),
    expiresOn: normalizeDate(row.expiresOn), publishDate: normalizeDate(row.publishDate) };
  const result = (disposition: RegulationScopeEntry['disposition'], explanation: string) => ({ ...entry, disposition, explanation });
  const start = entry.effectiveDate, end = entry.expiresOn, published = entry.publishDate;
  if ([start, end, published].some(value => value != null && !isRegulationScopeDate(value))
    || (start && end && start >= end) || (published && start && published > start)
    || (published && end && published >= end)) {
    return result('needs_confirmation', '日期记录无效或相互矛盾，请核实适用时间');
  }
  if ((row.legalStatus === 'in_force' && ((start && start > currentDay) || (end && end <= currentDay)))
    || ((row.legalStatus === 'superseded' || row.legalStatus === 'repealed') && end && end > currentDay)
    || (row.legalStatus === 'not_yet_effective' && start && start <= currentDay)) {
    return result('needs_confirmation', '当前法律效力与登记日期不一致，请核实适用时间');
  }
  if (published && asOf < published) return result('excluded', '基准日早于发布日期');
  if (start && asOf < start) return result('excluded', '基准日尚未生效');
  if (end && asOf >= end) return result('excluded', '基准日已到达失效日期');
  if (!start) return result('needs_confirmation', '未登记生效日期，无法确认适用起点');
  if (row.seriesId && (!row.legalStatus || row.legalStatus === 'unknown')) {
    return result('needs_confirmation', '关联版本未注明法律效力，需要确认');
  }
  if (row.legalStatus === 'superseded' || row.legalStatus === 'repealed') {
    if (!end) return asOf >= currentDay
      ? result('excluded', '当前已被替代或废止，未登记失效日期')
      : result('needs_confirmation', '未登记失效日期，历史适用区间需要确认');
  }
  return result('recommended', '登记日期支持基准日适用；地区适用性仍以实际业务为准');
}
export function previewRegulationScope(asOf: unknown): RegulationScopePreview {
  if (!isRegulationScopeDate(asOf)) throw new RegulationScopeError('INVALID_PARAMS', '基准日应为有效的 YYYY-MM-DD');
  const rows = getDB().prepare(`
    SELECT file.id AS fileId, file.regulation_name AS title, file.publish_date AS publishDate,
      file.effective_date AS effectiveDate, member.series_id AS seriesId, member.label,
      member.legal_status AS legalStatus, member.expires_on AS expiresOn, member.jurisdiction,
      member.document_number AS documentNumber
    FROM regulation_files file LEFT JOIN regulation_version_members member ON member.file_id = file.id
    ORDER BY file.id
  `).all().map((row: any) => Object.fromEntries(Object.entries(row).filter(([, value]) => value !== null))) as Row[];
  const currentDay = today();
  const entries = rows.map(row => classify(row, asOf, currentDay));
  const possibleBySeries = new Map<string, number>();
  for (const entry of entries) {
    if (entry.seriesId && entry.disposition !== 'excluded') {
      possibleBySeries.set(entry.seriesId, (possibleBySeries.get(entry.seriesId) || 0) + 1);
    }
  }
  for (const entry of entries) {
    if (entry.disposition !== 'recommended' || !entry.seriesId) continue;
    if ((possibleBySeries.get(entry.seriesId) || 0) > 1) {
      entry.disposition = 'needs_confirmation';
      entry.explanation = '同一系列存在适用区间重叠或日期不明的版本，需要确认';
    }
  }
  const revision = createHash('sha256').update(JSON.stringify({ asOf, company: getDBPath(), currentDay, rows })).digest('hex');
  return { asOf, revision, entries };
}
export function resolveRegulationScope(input: unknown): RegulationScopeSnapshot {
  const parsed = regulationScopeInputSchema.safeParse(input);
  if (!parsed.success) throw new RegulationScopeError('INVALID_PARAMS', '法规范围参数无效');
  const value = parsed.data;
  const preview = previewRegulationScope(value.asOf);
  if (value.revision !== preview.revision) throw new RegulationScopeError('INVALID_PARAMS', '法规目录或日期已变化，请重新确认范围');
  if (new Set(value.fileIds).size !== value.fileIds.length) throw new RegulationScopeError('INVALID_PARAMS', '法规范围包含重复文件');
  const entriesById = new Map(preview.entries.map(entry => [entry.fileId, entry]));
  const files = value.fileIds.map(id => {
    const file = entriesById.get(id);
    if (!file) throw new RegulationScopeError('INVALID_PARAMS', '所选法规已不存在');
    return file;
  });
  const series = files.map(file => file.seriesId).filter(Boolean);
  const needsReason = files.some(file => file.disposition !== 'recommended') || new Set(series).size !== series.length;
  const reason = value.reason?.trim();
  if (needsReason && !reason) throw new RegulationScopeError('CONFIRMATION_REQUIRED', '选择非推荐法规或同系列多个版本时，请填写选用依据');
  return { asOf: value.asOf, files, ...(reason ? { reason } : {}) };
}
