use rusqlite::Connection;

use crate::error::RegulationError;

const MIGRATION: &str = "
CREATE TABLE IF NOT EXISTS regulation_version_members (
  file_id TEXT PRIMARY KEY NOT NULL REFERENCES regulation_files(id) ON DELETE RESTRICT,
  series_id TEXT NOT NULL,
  sequence INTEGER NOT NULL CHECK(sequence >= 1),
  label TEXT NOT NULL,
  legal_status TEXT NOT NULL DEFAULT 'unknown'
    CHECK(legal_status IN ('unknown', 'not_yet_effective', 'in_force', 'superseded', 'repealed')),
  expires_on TEXT,
  document_number TEXT,
  jurisdiction TEXT,
  UNIQUE(series_id, sequence)
);
CREATE TABLE IF NOT EXISTS regulation_version_comparisons (
  id TEXT PRIMARY KEY NOT NULL,
  older_file_id TEXT NOT NULL UNIQUE REFERENCES regulation_version_members(file_id) ON DELETE RESTRICT,
  newer_file_id TEXT NOT NULL UNIQUE REFERENCES regulation_version_members(file_id) ON DELETE RESTRICT,
  unchanged_count INTEGER NOT NULL CHECK(unchanged_count >= 0),
  created_at INTEGER NOT NULL,
  CHECK(older_file_id <> newer_file_id)
);
CREATE TABLE IF NOT EXISTS regulation_version_changes (
  id TEXT PRIMARY KEY NOT NULL,
  comparison_id TEXT NOT NULL REFERENCES regulation_version_comparisons(id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK(position >= 0),
  number TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('added', 'removed', 'changed', 'ambiguous')),
  review_status TEXT NOT NULL DEFAULT 'pending' CHECK(review_status IN ('pending', 'reviewed')),
  review_note TEXT NOT NULL DEFAULT '',
  reviewed_at INTEGER,
  before_json TEXT NOT NULL,
  after_json TEXT NOT NULL,
  impacts_json TEXT NOT NULL,
  impact_count INTEGER NOT NULL CHECK(impact_count >= 0),
  UNIQUE(comparison_id, position)
);
";

pub(crate) fn prepare(conn: &Connection) -> Result<(), RegulationError> {
    conn.execute_batch("PRAGMA foreign_keys = ON;")?;
    Ok(())
}

/// Create the version tables used by schema 13. `regulation_files` must already exist.
pub fn migrate_regulation_versions(conn: &Connection) -> Result<(), RegulationError> {
    prepare(conn)?;
    conn.execute_batch(MIGRATION)?;
    Ok(())
}
