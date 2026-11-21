import type Database from 'better-sqlite3';

const tableNamePattern = /^CREATE TABLE(?: IF NOT EXISTS)?\s+(?:"work_permits"|`work_permits`|\[work_permits\]|work_permits)(?=\s*\()/i;
const statusCheckPattern = /CHECK\s*\(\s*(?:"status"|status)\s+IN\s*\(([^)]*)\)\s*\)/i;

/** Runs in initDatabase's migration transaction with foreign keys temporarily disabled. */
export function migrateWorkPermitLifecycle(db: Database.Database): void {
  const table = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'work_permits'")
    .get() as { sql: string } | undefined;
  if (!table) throw new Error('缺少危险作业申请表');

  const statusCheck = table.sql.match(statusCheckPattern);
  if (statusCheck && !['executing', 'suspended', 'closed'].every(status => statusCheck[1].includes("'" + status + "'"))) {
    if (!tableNamePattern.test(table.sql)) throw new Error('无法识别危险作业申请表结构');
    const dependentObjects = db.prepare(
      "SELECT sql FROM sqlite_master WHERE type IN ('index', 'trigger') AND tbl_name = 'work_permits' AND sql IS NOT NULL"
    ).all() as { sql: string }[];
    const newStatuses = ['executing', 'suspended', 'closed'].map(status => "'" + status + "'")
      .filter(status => !statusCheck[1].includes(status));
    const replacement = table.sql.replace(tableNamePattern, 'CREATE TABLE work_permits_c2a')
      .replace(statusCheckPattern, "CHECK(status IN (" + [statusCheck[1], ...newStatuses].join(', ') + "))");
    const columns = (db.pragma('table_info(work_permits)') as { name: string }[])
      .map(column => '"' + column.name.replace(/"/g, '""') + '"').join(', ');

    db.exec(replacement);
    db.exec(`
      INSERT INTO work_permits_c2a (${columns}) SELECT ${columns} FROM work_permits;
      DROP TABLE work_permits;
      ALTER TABLE work_permits_c2a RENAME TO work_permits;
    `);
    for (const object of dependentObjects) db.exec(object.sql);
  }

  const columns = db.pragma('table_info(work_permits)') as { name: string }[];
  if (!columns.some(column => column.name === 'revision')) {
    db.exec('ALTER TABLE work_permits ADD COLUMN revision INTEGER NOT NULL DEFAULT 0');
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS work_permit_events (
      id TEXT PRIMARY KEY,
      permit_id TEXT NOT NULL REFERENCES work_permits(id),
      actor TEXT NOT NULL,
      action TEXT NOT NULL,
      from_status TEXT NOT NULL,
      to_status TEXT NOT NULL,
      note TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      qualification_snapshot TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_work_permit_events_permit ON work_permit_events(permit_id);
  `);
}
