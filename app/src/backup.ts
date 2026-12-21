// Pure JSON backup export & strictly validated import (no RN imports; unit-tested with tsx).
import type { DB, IntakeEntry } from './types';
import { migrate } from './logic';
import { VERSION_NAME } from './version';

export const BACKUP_FORMAT = 'pantry-chef-backup' as const;
export const BACKUP_VERSION = 1 as const;
export const MAX_BACKUP_BYTES = 10 * 1024 * 1024; // 10 MB safety cap

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MONTH_RE = /^\d{4}-\d{2}$/;

export type BackupPayload = {
  format: typeof BACKUP_FORMAT;
  backupVersion: typeof BACKUP_VERSION;
  appVersion: string;
  exportedAt: string;
  db: DB;
  archivedIntake: Record<string, IntakeEntry[]>;
};

export type ParsedBackup =
  | { ok: true; db: DB; archivedIntake: Record<string, IntakeEntry[]>; exportedAt: string; appVersion: string }
  | { ok: false; error: string };

export function exportBackupJSON(
  db: DB,
  archivedIntake: Record<string, IntakeEntry[]> = {},
  now = new Date(),
): string {
  const cleanArchive: Record<string, IntakeEntry[]> = {};
  for (const ym of Object.keys(archivedIntake).sort()) {
    if (MONTH_RE.test(ym) && Array.isArray(archivedIntake[ym]) && archivedIntake[ym].length > 0) {
      cleanArchive[ym] = archivedIntake[ym];
    }
  }
  const payload: BackupPayload = {
    format: BACKUP_FORMAT,
    backupVersion: BACKUP_VERSION,
    appVersion: VERSION_NAME,
    exportedAt: now.toISOString(),
    db,
    archivedIntake: cleanArchive,
  };
  return JSON.stringify(payload);
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function isValidIntakeEntry(e: unknown): e is IntakeEntry {
  if (!isPlainObject(e)) return false;
  return typeof e.id === 'string' && e.id.length > 0 && typeof e.at === 'number' && Number.isFinite(e.at) && typeof e.label === 'string';
}

export function parseBackupJSON(raw: string): ParsedBackup {
  if (typeof raw !== 'string') return { ok: false, error: 'Backup data must be text.' };
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, error: 'Backup data is empty.' };
  if (trimmed.length > MAX_BACKUP_BYTES) {
    return { ok: false, error: `Backup is too large (limit is ${Math.round(MAX_BACKUP_BYTES / (1024 * 1024))} MB).` };
  }

  let poisonedKey: string | null = null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed, (key, value) => {
      if (FORBIDDEN_KEYS.has(key)) {
        poisonedKey = key;
        return undefined;
      }
      return value;
    });
  } catch {
    return { ok: false, error: 'Backup is not valid JSON.' };
  }

  if (poisonedKey) {
    return { ok: false, error: `Backup contains disallowed key "${poisonedKey}".` };
  }
  if (!isPlainObject(parsed)) {
    return { ok: false, error: 'Backup root must be a JSON object.' };
  }
  if (parsed.format !== BACKUP_FORMAT) {
    return { ok: false, error: 'This file is not a Pantry Chef backup.' };
  }
  if (parsed.backupVersion !== BACKUP_VERSION) {
    return { ok: false, error: `Unsupported backup version: ${String(parsed.backupVersion)}.` };
  }
  if (!isPlainObject(parsed.db)) {
    return { ok: false, error: 'Backup is missing its database object.' };
  }
  const rawDb = parsed.db;
  if (!Array.isArray(rawDb.items)) {
    return { ok: false, error: 'Backup database is missing the items list.' };
  }
  for (const field of ['profiles', 'bookmarks', 'dismissedRecipes', 'shopping', 'intake'] as const) {
    if (rawDb[field] !== undefined && !Array.isArray(rawDb[field])) {
      return { ok: false, error: `Backup field "db.${field}" must be a list.` };
    }
  }
  for (const item of rawDb.items) {
    if (!isPlainObject(item) || typeof item.id !== 'string' || typeof item.name !== 'string') {
      return { ok: false, error: 'Backup contains a malformed pantry item.' };
    }
  }
  if (Array.isArray(rawDb.intake)) {
    for (const entry of rawDb.intake) {
      if (!isValidIntakeEntry(entry)) {
        return { ok: false, error: 'Backup contains a malformed intake entry.' };
      }
    }
  }

  const archivedIntake: Record<string, IntakeEntry[]> = {};
  if (parsed.archivedIntake !== undefined) {
    if (!isPlainObject(parsed.archivedIntake)) {
      return { ok: false, error: 'Backup archivedIntake must be an object.' };
    }
    for (const [ym, rows] of Object.entries(parsed.archivedIntake)) {
      if (!MONTH_RE.test(ym)) {
        return { ok: false, error: `Invalid archived intake month key "${ym}".` };
      }
      if (!Array.isArray(rows) || !rows.every(isValidIntakeEntry)) {
        return { ok: false, error: `Invalid archived intake entries for ${ym}.` };
      }
      archivedIntake[ym] = rows;
    }
  }

  const db = migrate(rawDb);
  const exportedAt = typeof parsed.exportedAt === 'string' ? parsed.exportedAt : '';
  const appVersion = typeof parsed.appVersion === 'string' ? parsed.appVersion : '';
  return { ok: true, db, archivedIntake, exportedAt, appVersion };
}
