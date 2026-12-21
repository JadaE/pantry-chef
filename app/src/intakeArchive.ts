// Intake log archiving: keeps the main DB JSON blob bounded by moving entries older than 90 days
// into per-month storage keys (`pantry_intake_archive_YYYY-MM`). Pure TypeScript (no RN imports).
import type { IntakeEntry } from './types';
import { toISO } from './logic';

export const ARCHIVE_KEY_PREFIX = 'pantry_intake_archive_';
export const DEFAULT_RETENTION_DAYS = 90;
const DAY_MS = 86400000;
const MONTH_RE = /^\d{4}-\d{2}$/;

export type KVStore = {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
  getAllKeys(): Promise<readonly string[]>;
};

export function monthKeyOf(at: number): string {
  return toISO(new Date(at)).slice(0, 7);
}

export function archiveKeyForMonth(ym: string): string {
  return ARCHIVE_KEY_PREFIX + ym;
}

export function isArchiveKey(key: string): boolean {
  return key.startsWith(ARCHIVE_KEY_PREFIX) && MONTH_RE.test(key.slice(ARCHIVE_KEY_PREFIX.length));
}

export function monthFromArchiveKey(key: string): string | null {
  if (!isArchiveKey(key)) return null;
  return key.slice(ARCHIVE_KEY_PREFIX.length);
}

export function partitionIntake(
  entries: readonly IntakeEntry[],
  retentionDays = DEFAULT_RETENTION_DAYS,
  nowMs = Date.now(),
): { active: IntakeEntry[]; archivedByMonth: Record<string, IntakeEntry[]> } {
  const cutoff = nowMs - Math.max(1, retentionDays) * DAY_MS;
  const active: IntakeEntry[] = [];
  const archivedByMonth: Record<string, IntakeEntry[]> = {};
  for (const e of entries) {
    if (typeof e.at === 'number' && Number.isFinite(e.at) && e.at < cutoff) {
      const ym = monthKeyOf(e.at);
      (archivedByMonth[ym] ||= []).push(e);
    } else {
      active.push(e);
    }
  }
  return { active, archivedByMonth };
}

/** Merge two entry lists by id (incoming overrides existing on duplicate id), sorted newest-first. */
export function mergeIntakeEntries(existing: readonly IntakeEntry[], incoming: readonly IntakeEntry[]): IntakeEntry[] {
  const byId = new Map<string, IntakeEntry>();
  for (const e of existing) if (e && typeof e.id === 'string') byId.set(e.id, e);
  for (const e of incoming) if (e && typeof e.id === 'string') byId.set(e.id, e);
  return Array.from(byId.values()).sort((a, b) => b.at - a.at);
}

export async function listArchivedMonths(kv: KVStore): Promise<string[]> {
  const keys = await kv.getAllKeys();
  return keys
    .map(monthFromArchiveKey)
    .filter((m): m is string => m !== null)
    .sort((a, b) => b.localeCompare(a));
}

export async function readArchivedMonth(kv: KVStore, ym: string): Promise<IntakeEntry[]> {
  if (!MONTH_RE.test(ym)) return [];
  try {
    const raw = await kv.getItem(archiveKeyForMonth(ym));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export async function readAllArchivedIntake(kv: KVStore): Promise<Record<string, IntakeEntry[]>> {
  const months = await listArchivedMonths(kv);
  const out: Record<string, IntakeEntry[]> = {};
  for (const ym of months) {
    const rows = await readArchivedMonth(kv, ym);
    if (rows.length) out[ym] = rows;
  }
  return out;
}

export async function writeArchivedMonth(kv: KVStore, ym: string, entries: readonly IntakeEntry[]): Promise<void> {
  if (!MONTH_RE.test(ym)) throw new Error('Invalid archive month: ' + ym);
  const existing = await readArchivedMonth(kv, ym);
  const merged = mergeIntakeEntries(existing, entries);
  await kv.setItem(archiveKeyForMonth(ym), JSON.stringify(merged));
}

/** Partition entries older than `retentionDays` into per-month keys and return the remaining active entries. */
export async function archiveOldIntake(
  kv: KVStore,
  entries: readonly IntakeEntry[],
  retentionDays = DEFAULT_RETENTION_DAYS,
  nowMs = Date.now(),
): Promise<{ active: IntakeEntry[]; archivedCount: number; monthsTouched: string[] }> {
  const { active, archivedByMonth } = partitionIntake(entries, retentionDays, nowMs);
  const monthsTouched = Object.keys(archivedByMonth).sort();
  let archivedCount = 0;
  for (const ym of monthsTouched) {
    const rows = archivedByMonth[ym];
    await writeArchivedMonth(kv, ym, rows);
    archivedCount += rows.length;
  }
  return { active, archivedCount, monthsTouched };
}

/** Replace all archived intake months (used when restoring a backup). */
export async function replaceAllArchivedIntake(
  kv: KVStore,
  byMonth: Record<string, IntakeEntry[]>,
): Promise<void> {
  const existingMonths = await listArchivedMonths(kv);
  const nextMonths = new Set(Object.keys(byMonth).filter(m => MONTH_RE.test(m) && byMonth[m]?.length));
  for (const ym of existingMonths) {
    if (!nextMonths.has(ym)) await kv.removeItem(archiveKeyForMonth(ym));
  }
  for (const ym of nextMonths) {
    const sorted = mergeIntakeEntries([], byMonth[ym]);
    await kv.setItem(archiveKeyForMonth(ym), JSON.stringify(sorted));
  }
}
