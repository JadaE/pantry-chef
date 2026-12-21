// On-device storage: one JSON document in AsyncStorage (plus per-month intake archives and small caches). No accounts, no backend.
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { DB, IntakeEntry } from './types';
import { migrate } from './logic';
import {
  archiveOldIntake,
  DEFAULT_RETENTION_DAYS,
  listArchivedMonths,
  readAllArchivedIntake,
  readArchivedMonth,
  replaceAllArchivedIntake,
} from './intakeArchive';
import { configureNetCache } from './net';

const KEY = 'pantrychef:db';

// ---------- save-error state ----------
type SaveErrorListener = (err: string | null) => void;
const saveErrorListeners = new Set<SaveErrorListener>();
let lastSaveError: string | null = null;
let lastFailedDB: DB | null = null;

function setSaveError(err: string | null, failedDb: DB | null = null) {
  lastSaveError = err;
  lastFailedDB = err ? failedDb : null;
  saveErrorListeners.forEach(fn => {
    try { fn(lastSaveError); } catch {}
  });
}

export function getSaveError(): string | null {
  return lastSaveError;
}

export function subscribeSaveError(fn: SaveErrorListener): () => void {
  saveErrorListeners.add(fn);
  fn(lastSaveError);
  return () => { saveErrorListeners.delete(fn); };
}

export function dismissSaveError() {
  lastSaveError = null;
  saveErrorListeners.forEach(fn => {
    try { fn(null); } catch {}
  });
}

async function writeNow(db: DB): Promise<boolean> {
  try {
    let toWrite = db;
    if (db.intake.length > 0) {
      const res = await archiveOldIntake(AsyncStorage, db.intake, DEFAULT_RETENTION_DAYS);
      if (res.archivedCount > 0) {
        toWrite = { ...db, intake: res.active };
      }
    }
    await AsyncStorage.setItem(KEY, JSON.stringify(toWrite));
    if (lastSaveError !== null || lastFailedDB !== null) setSaveError(null, null);
    return true;
  } catch (e: any) {
    const msg = e?.message ? String(e.message) : 'Storage write failed';
    setSaveError(msg, db);
    return false;
  }
}

export async function loadDB(): Promise<DB> {
  let db: DB;
  try {
    const s = await AsyncStorage.getItem(KEY);
    db = migrate(s ? JSON.parse(s) : null);
  } catch {
    return migrate(null);
  }
  // Archiving is best-effort: if an archive write fails (e.g. storage full), keep the loaded data untrimmed
  // instead of falling back to an empty database (which the next save would then persist).
  try {
    if (db.intake.length > 0) {
      const res = await archiveOldIntake(AsyncStorage, db.intake, DEFAULT_RETENTION_DAYS);
      if (res.archivedCount > 0) {
        const trimmed = { ...db, intake: res.active };
        await AsyncStorage.setItem(KEY, JSON.stringify(trimmed)).catch(() => {});
        return trimmed;
      }
    }
  } catch {}
  return db;
}

let timer: any = null;
let pending: DB | null = null;

export function saveDB(db: DB) {
  pending = db;
  if (timer) return;
  timer = setTimeout(async () => {
    timer = null;
    const d = pending;
    pending = null;
    if (d) await writeNow(d);
  }, 250);
}

export async function flushDB(): Promise<boolean> {
  if (timer) { clearTimeout(timer); timer = null; }
  if (pending) {
    const d = pending;
    pending = null;
    return writeNow(d);
  }
  return true;
}

export async function retrySave(): Promise<boolean> {
  if (timer) { clearTimeout(timer); timer = null; }
  const target = pending ?? lastFailedDB;
  pending = null;
  if (!target) {
    setSaveError(null, null);
    return true;
  }
  return writeNow(target);
}

// ---------- archived intake helpers ----------
export const listArchivedIntakeMonths = () => listArchivedMonths(AsyncStorage);
export const loadArchivedIntakeMonth = (ym: string) => readArchivedMonth(AsyncStorage, ym);
export const loadAllArchivedIntake = () => readAllArchivedIntake(AsyncStorage);
export const restoreArchivedIntake = (byMonth: Record<string, IntakeEntry[]>) => replaceAllArchivedIntake(AsyncStorage, byMonth);

// ---------- small key/value + JSON cache with max age ----------
export const loadSetting = (k: string) => AsyncStorage.getItem('pantrychef:set:' + k);
export const saveSetting = (k: string, v: string) => AsyncStorage.setItem('pantrychef:set:' + k, v);
export async function cacheGet<T>(k: string, maxAgeMs: number): Promise<T | undefined> {
  try {
    const s = await AsyncStorage.getItem('pantrychef:cache:' + k);
    if (!s) return undefined;
    const o = JSON.parse(s);
    if (Date.now() - o.t > maxAgeMs) return undefined;
    return o.v as T;
  } catch {
    return undefined;
  }
}
export async function cacheSet(k: string, v: any) {
  try { await AsyncStorage.setItem('pantrychef:cache:' + k, JSON.stringify({ t: Date.now(), v })); } catch {}
}
export async function clearCaches() {
  const ks = (await AsyncStorage.getAllKeys()).filter(k => k.startsWith('pantrychef:cache:'));
  await AsyncStorage.multiRemove(ks);
  return ks.length;
}

configureNetCache({ get: cacheGet, set: cacheSet });
