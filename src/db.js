import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';

export const HOUR = 3600000;
export const DAY = 24 * HOUR;
export const START = Date.parse('2027-01-10T15:00:00Z');
export const defaults = { intensity: 'insistente', email: true, mobile: true, start: 8, end: 22,
  zone: 'America/Santiago', threshold: 20000, currency: 'CLP' };
export function openDb(file = ':memory:') {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=4000;
    CREATE TABLE IF NOT EXISTS accounts(id TEXT PRIMARY KEY, session TEXT UNIQUE, clock INTEGER, prefs TEXT NOT NULL,
      source TEXT DEFAULT 'desconectado', token TEXT, oauth TEXT, oauthUntil INTEGER, lastScan INTEGER, loaded INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS subs(id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES accounts ON DELETE CASCADE,
      vendor TEXT NOT NULL, source TEXT NOT NULL, name TEXT NOT NULL, amount TEXT, currency TEXT, freq TEXT,
      charge INTEGER, certainty TEXT NOT NULL, deadline INTEGER, limitCert TEXT NOT NULL,
      cycle INTEGER DEFAULT 1, decision TEXT, snooze INTEGER, status TEXT DEFAULT 'activa',
      unknown INTEGER DEFAULT 0, edited INTEGER DEFAULT 0, latest INTEGER, confidence TEXT DEFAULT 'explícita', UNIQUE(owner,source,vendor));
    CREATE TABLE IF NOT EXISTS receipts(owner TEXT NOT NULL REFERENCES accounts ON DELETE CASCADE, source TEXT, fingerprint TEXT,
      sub TEXT NOT NULL REFERENCES subs ON DELETE CASCADE, received INTEGER, PRIMARY KEY(owner,source,fingerprint));
    CREATE TABLE IF NOT EXISTS alerts(id TEXT PRIMARY KEY, sub TEXT NOT NULL REFERENCES subs ON DELETE CASCADE,
      cycle INTEGER, stage TEXT, channel TEXT, at INTEGER, state TEXT NOT NULL, UNIQUE(sub,cycle,stage));
    CREATE TABLE IF NOT EXISTS orders(id TEXT PRIMARY KEY, sub TEXT NOT NULL REFERENCES subs ON DELETE CASCADE,
      cycle INTEGER, at INTEGER, outcome TEXT, state TEXT NOT NULL, attempted INTEGER, proof TEXT);
    CREATE UNIQUE INDEX IF NOT EXISTS one_order ON orders(sub,cycle) WHERE state!='revocada';
    CREATE TABLE IF NOT EXISTS confirmations(ticket TEXT PRIMARY KEY, orderId TEXT UNIQUE REFERENCES orders ON DELETE CASCADE, sub TEXT);
  `);
  return db;
}
export function atomic(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const value = fn(); db.exec('COMMIT'); return value; }
  catch (err) { db.exec('ROLLBACK'); throw err; }
}
export function createAccount(db, session, demo, id = randomUUID()) {
  db.prepare('INSERT INTO accounts(id,session,clock,prefs) VALUES(?,?,?,?)')
    .run(id, session, demo ? START : null, JSON.stringify({...defaults,intensity:demo?'insistente':'simple'}));
  return id;
}
export function account(db, id) { return db.prepare('SELECT * FROM accounts WHERE id=?').get(id); }
export function now(a) { return a.clock ?? Date.now(); }
export function owned(db, owner, id) {
  const s = db.prepare('SELECT * FROM subs WHERE owner=? AND id=?').get(owner,id);
  if (!s) fail('Suscripción inexistente.',404);
  return s;
}
export function fail(message, status = 400, extra = {}) {
  throw Object.assign(new Error(message), { status, ...extra });
}
