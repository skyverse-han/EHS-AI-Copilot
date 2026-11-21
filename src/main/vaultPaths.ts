import crypto from 'node:crypto';

function identityToken(value: string, fallback: string): string {
  const raw = String(value || '');
  const safe = raw.replace(/[^a-zA-Z0-9_-]/g, '_');
  if (safe && safe.length <= 48) return safe;
  const hash = crypto.createHash('sha256').update(raw || fallback).digest('hex').slice(0, 16);
  return safe ? `${safe.slice(0, 24)}-${hash}` : hash;
}

function safeRegulationName(value: unknown): string {
  const normalized = String(value || '法规')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\.\./g, '_')
    .replace(/[^a-zA-Z0-9一-鿿\-_ ]/g, '_')
    .trim()
    .slice(0, 100);
  return normalized || '法规';
}

/**
 * Stable Vault output names. The file ID avoids collisions between equally
 * titled regulations; company ID also isolates cloned databases when several
 * companies intentionally share an external Vault directory.
 */
export function getVaultArtifactRelativePaths(
  regulationName: unknown,
  regulationFileId: string,
  companyId?: string | null,
): { regulation: string; assessment: string } {
  const name = safeRegulationName(regulationName);
  const fileToken = identityToken(regulationFileId, 'regulation-file');
  const companyToken = companyId ? `--${identityToken(companyId, 'company')}` : '';
  const suffix = `--${fileToken}${companyToken}`;
  return {
    regulation: `regulations/${name}${suffix}.md`,
    assessment: `assessments/${name}${suffix}-评价.md`,
  };
}

/**
 * Reports are persisted in the owning company's database. Including both that
 * stable report ID and company ID keeps equal titles isolated in a shared
 * external Vault without guessing ownership of legacy title-only files.
 */
export function getVaultReportRelativePath(reportId: string, companyId: string): string {
  const reportToken = identityToken(reportId, 'report');
  const companyToken = identityToken(companyId, 'company');
  return `reports/${reportToken}--${companyToken}.md`;
}
