import type Database from 'better-sqlite3';

export function migrateRiskCandidateAdoptions(db: Database.Database): void {
  // 保留已删除风险的采纳记录，用于审计和阻止重复入库。
  db.exec(`
    CREATE TABLE IF NOT EXISTS risk_candidate_adoptions (
      candidate_id TEXT PRIMARY KEY NOT NULL,
      company_id TEXT NOT NULL,
      activity_id INTEGER NOT NULL,
      activity_hash TEXT NOT NULL,
      risk_id INTEGER NOT NULL,
      suggestion_json TEXT NOT NULL,
      citations_json TEXT NOT NULL,
      prompt_version TEXT NOT NULL,
      model TEXT NOT NULL,
      lec_l REAL NOT NULL,
      lec_e REAL NOT NULL,
      lec_c REAL NOT NULL,
      lec_d REAL NOT NULL,
      risk_level TEXT NOT NULL,
      adopted_at INTEGER NOT NULL
    )
  `);
}
