import type { Database } from 'better-sqlite3';
export function migrateRemediation(db: Database): void {
    db.exec(`
 CREATE TABLE IF NOT EXISTS risk_company_profiles(company_id TEXT PRIMARY KEY REFERENCES companies(id), profile_json TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS inspection_executions(id TEXT PRIMARY KEY,company_id TEXT NOT NULL REFERENCES companies(id),payload TEXT NOT NULL,created_at INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS remediation_orders(id TEXT PRIMARY KEY,company_id TEXT NOT NULL REFERENCES companies(id),source_kind TEXT NOT NULL,source_id TEXT NOT NULL,status TEXT NOT NULL,revision INTEGER NOT NULL,payload TEXT NOT NULL,updated_at INTEGER NOT NULL);
 CREATE UNIQUE INDEX IF NOT EXISTS remediation_active_source ON remediation_orders(company_id,source_kind,source_id) WHERE status!='closed';
 CREATE TABLE IF NOT EXISTS remediation_requests(company_id TEXT NOT NULL,request_id TEXT NOT NULL,order_id TEXT NOT NULL REFERENCES remediation_orders(id),input_json TEXT NOT NULL,PRIMARY KEY(company_id,request_id));
 CREATE TABLE IF NOT EXISTS remediation_events(id TEXT PRIMARY KEY,order_id TEXT NOT NULL REFERENCES remediation_orders(id),payload TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS remediation_evidence(id TEXT PRIMARY KEY,order_id TEXT NOT NULL REFERENCES remediation_orders(id),payload TEXT NOT NULL,removed_at INTEGER);
 CREATE INDEX IF NOT EXISTS remediation_company_updated ON remediation_orders(company_id,updated_at DESC);
 CREATE INDEX IF NOT EXISTS inspection_company_created ON inspection_executions(company_id,created_at DESC);
 `);
}
