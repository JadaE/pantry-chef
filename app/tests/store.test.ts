// Regression: a failing intake-archive write at startup must not make loadDB() return an empty database.
import assert from 'node:assert/strict';

const mem = new Map<string, string>();
let failArchiveWrites = false;
const mock = {
  getItem: async (k: string) => mem.get(k) ?? null,
  setItem: async (k: string, v: string) => {
    if (failArchiveWrites && k.startsWith('pantry_intake_archive_')) throw new Error('QuotaExceededError: storage full');
    mem.set(k, v);
  },
  removeItem: async (k: string) => { mem.delete(k); },
  getAllKeys: async () => [...mem.keys()],
  multiRemove: async (ks: string[]) => ks.forEach(k => mem.delete(k)),
};
const p = require.resolve('@react-native-async-storage/async-storage');
require.cache[p] = { id: p, filename: p, loaded: true, exports: { __esModule: true, default: mock } } as any;

(async () => {
  const { loadDB } = require('../src/store');
  const DAY = 86400000;
  const now = Date.now();
  const oldAt = now - 200 * DAY;
  const oldYm = (() => { const d = new Date(oldAt); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; })();
  const stored = {
    schema: 1,
    items: [
      { id: 'i1', name: 'Oats', category: 'Pantry', quantity: 1, unit: 'box', percentLeft: 50, purchasedOn: null, expiresOn: null, photoUri: null, notes: '', createdAt: 1, updatedAt: 1 },
      { id: 'i2', name: 'Broccoli', category: 'Produce', quantity: 2, unit: 'pcs', percentLeft: 100, purchasedOn: null, expiresOn: null, photoUri: null, notes: '', createdAt: 1, updatedAt: 1 },
    ],
    intake: [
      { id: 'recent', at: now - 2 * DAY, label: 'Recent meal', servings: 1 },
      { id: 'old1', at: oldAt, label: 'Old meal', servings: 1 },
      { id: 'old2', at: oldAt - 3 * DAY, label: 'Older meal', servings: 2 },
    ],
  };
  const raw = JSON.stringify(stored);
  let passed = 0;

  // 1. Archive write throws on startup: loadDB returns the loaded, untrimmed DB with everything preserved.
  mem.clear(); mem.set('pantrychef:db', raw); failArchiveWrites = true;
  const db = await loadDB();
  assert.deepEqual(db.items.map((i: any) => i.id), ['i1', 'i2'], 'items must be preserved');
  assert.deepEqual(db.intake.map((e: any) => e.id).sort(), ['old1', 'old2', 'recent'], 'all intake entries must be preserved (untrimmed)');
  assert.equal(mem.get('pantrychef:db'), raw, 'stored DB must be untouched');
  assert.equal(mem.has('pantry_intake_archive_' + oldYm), false);
  passed++;

  // 2. Control: when archiving works, old entries move to the month archive and the active log is trimmed.
  mem.clear(); mem.set('pantrychef:db', raw); failArchiveWrites = false;
  const ok = await loadDB();
  assert.deepEqual(ok.items.map((i: any) => i.id), ['i1', 'i2']);
  assert.deepEqual(ok.intake.map((e: any) => e.id), ['recent']);
  assert.equal(JSON.parse(mem.get('pantry_intake_archive_' + oldYm)!).length, 2);
  passed++;

  console.log(`store tests: ${passed} passed`);
})();
