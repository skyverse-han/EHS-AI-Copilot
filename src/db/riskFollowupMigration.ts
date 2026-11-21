import type Database from 'better-sqlite3';

export function migrateRiskFollowupAdoptions(db: Database.Database): void {
  // 正式项删除后仍保留审计与防重复记录。
  db.exec(`
    CREATE TABLE IF NOT EXISTS risk_followup_adoptions (
      candidate_id TEXT PRIMARY KEY NOT NULL,
      company_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('control', 'inspection')),
      risk_id INTEGER NOT NULL,
      item_id INTEGER NOT NULL,
      control_measure_id INTEGER,
      suggestion_json TEXT NOT NULL,
      source_json TEXT NOT NULL,
      source_hash TEXT NOT NULL,
      citations_json TEXT NOT NULL,
      prompt_version TEXT NOT NULL,
      model TEXT NOT NULL,
      adopted_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_risk_followup_adoptions_item
      ON risk_followup_adoptions(company_id, kind, item_id);
  `);
}
