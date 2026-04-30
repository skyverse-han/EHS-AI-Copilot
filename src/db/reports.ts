import { getDB } from './database';

interface ReportRow {
  id: string;
  regulation_file_id: string | null;
  generated_time: number;
  type: 'single' | 'enterprise';
  title: string;
  content: string;
}

export function insertReport(report: ReportRow): void {
  const db = getDB();
  db.prepare(`
    INSERT INTO reports (id, regulation_file_id, generated_time, type, title, content)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(report.id, report.regulation_file_id, report.generated_time, report.type, report.title, report.content);
}

export function getReportsByType(type?: 'single' | 'enterprise'): ReportRow[] {
  const db = getDB();
  if (type) {
    return db.prepare('SELECT * FROM reports WHERE type = ? ORDER BY generated_time DESC').all(type) as ReportRow[];
  }
  return db.prepare('SELECT * FROM reports ORDER BY generated_time DESC').all() as ReportRow[];
}

export function getReportById(id: string): ReportRow | null {
  const db = getDB();
  const row: any = db.prepare('SELECT * FROM reports WHERE id = ?').get(id);
  return row || null;
}

export function deleteReport(id: string): void {
  const db = getDB();
  db.prepare('DELETE FROM reports WHERE id = ?').run(id);
}
