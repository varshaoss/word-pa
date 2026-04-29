import { Database } from "bun:sqlite";
import * as sqliteVec from "sqlite-vec";
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export type DB = Database;

const SCHEMA = `
PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;

CREATE TABLE IF NOT EXISTS roots (
  id          INTEGER PRIMARY KEY,
  path        TEXT UNIQUE NOT NULL,
  added_at    INTEGER NOT NULL,
  indexed_at  INTEGER
);

CREATE TABLE IF NOT EXISTS files (
  id            INTEGER PRIMARY KEY,
  root_id       INTEGER NOT NULL REFERENCES roots(id) ON DELETE CASCADE,
  relpath       TEXT NOT NULL,
  mtime_ms      INTEGER NOT NULL,
  size_bytes    INTEGER NOT NULL,
  content_hash  TEXT NOT NULL,
  UNIQUE(root_id, relpath)
);

CREATE TABLE IF NOT EXISTS chunks (
  id            INTEGER PRIMARY KEY,
  file_id       INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  chunk_idx     INTEGER NOT NULL,
  text          TEXT NOT NULL,
  start_offset  INTEGER NOT NULL,
  end_offset    INTEGER NOT NULL
);

CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts
  USING fts5(text, content='chunks', content_rowid='id', tokenize = 'porter unicode61');

CREATE VIRTUAL TABLE IF NOT EXISTS chunks_vec
  USING vec0(embedding float[384]);
`;

export function dbPathFor(primaryRoot: string): string {
  return join(resolve(primaryRoot), ".word-pa", "index.db");
}

export function openDb(dbPath: string): DB {
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  // sqlite-vec must be loaded before the vec0 virtual table can be created.
  sqliteVec.load(db);
  db.exec(SCHEMA);
  return db;
}
