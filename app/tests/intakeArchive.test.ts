import assert from 'node:assert/strict';
import type { IntakeEntry } from '../src/types';
import {
  ARCHIVE_KEY_PREFIX,
  DEFAULT_RETENTION_DAYS,
  archiveKeyForMonth,
  archiveOldIntake,
  isArchiveKey,
  listArchivedMonths,
  mergeIntakeEntries,
  monthFromArchiveKey,
  monthKeyOf,
  partitionIntake,
  readAllArchivedIntake,
  readArchivedMonth,
  replaceAllArchivedIntake,
  type KVStore,
} from '../src/intakeArchive';

function memKV(): KVStore & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    async getItem(k) { return map.has(k) ? map.get(k)! : null; },
    async setItem(k, v) { map.set(k, v); },
    async removeItem(k) { map.delete(k); },
    async getAllKeys() { return Array.from(map.keys()); },
  };
}

const mkEntry = (id: string, isoDate: string): IntakeEntry => ({
  id,
  at: new Date(isoDate + 'T12:00:00').getTime(),
  profileId: null,
  meal: 'lunch',
  label: 'Food ' + id,
  amountText: '1 serving',
  servings: 1,
  calories: 200,
  nutrients: {},
  hasNutrition: true,
});

let passed = 0;
const run = async (fn: () => Promise<void> | void) => { await fn(); passed++; };

(async () => {
  await run(() => {
    assert.equal(DEFAULT_RETENTION_DAYS, 90);
    assert.equal(archiveKeyForMonth('2026-08'), ARCHIVE_KEY_PREFIX + '2026-08');
    assert.equal(isArchiveKey('pantry_intake_archive_2026-08'), true);
    assert.equal(isArchiveKey('pantry_intake_archive_bad'), false);
    assert.equal(isArchiveKey('pantrychef:db'), false);
    assert.equal(monthFromArchiveKey('pantry_intake_archive_2026-08'), '2026-08');
    assert.equal(monthFromArchiveKey('pantrychef:db'), null);
  });

  await run(() => {
    const now = new Date('2026-12-21T12:00:00').getTime();
    const entries = [
      mkEntry('new1', '2026-12-20'),
      mkEntry('edge', '2026-09-23'), // 89 days ago -> active
      mkEntry('old1', '2026-09-10'), // >90 days -> 2026-09
      mkEntry('old2', '2026-08-15'), // >90 days -> 2026-08
      mkEntry('old3', '2026-08-01'), // >90 days -> 2026-08
    ];
    const { active, archivedByMonth } = partitionIntake(entries, 90, now);
    assert.deepEqual(active.map(e => e.id), ['new1', 'edge']);
    assert.deepEqual(Object.keys(archivedByMonth).sort(), ['2026-08', '2026-09']);
    assert.equal(archivedByMonth['2026-08'].length, 2);
    assert.equal(archivedByMonth['2026-09'].length, 1);
    assert.equal(monthKeyOf(entries[3].at), '2026-08');
  });

  await run(() => {
    const a = mkEntry('1', '2026-08-01');
    const b = { ...mkEntry('1', '2026-08-01'), label: 'Updated 1' };
    const c = mkEntry('2', '2026-08-10');
    const merged = mergeIntakeEntries([a], [b, c]);
    assert.deepEqual(merged.map(e => e.id), ['2', '1']);
    assert.equal(merged[1].label, 'Updated 1');
  });

  await run(async () => {
    const kv = memKV();
    const now = new Date('2026-12-21T12:00:00').getTime();
    const r1 = await archiveOldIntake(kv, [
      mkEntry('a1', '2026-12-15'),
      mkEntry('o1', '2026-08-05'),
      mkEntry('o2', '2026-07-10'),
    ], 90, now);
    assert.equal(r1.active.length, 1);
    assert.equal(r1.archivedCount, 2);
    assert.deepEqual(r1.monthsTouched, ['2026-07', '2026-08']);
    assert.deepEqual(await listArchivedMonths(kv), ['2026-08', '2026-07']);

    // Archiving another entry in an existing month merges without losing prior entries
    await archiveOldIntake(kv, [mkEntry('o3', '2026-08-20')], 90, now);
    const aug = await readArchivedMonth(kv, '2026-08');
    assert.deepEqual(aug.map(e => e.id), ['o3', 'o1']);

    const all = await readAllArchivedIntake(kv);
    assert.deepEqual(Object.keys(all).sort(), ['2026-07', '2026-08']);
    assert.equal(all['2026-08'].length, 2);
    assert.equal(all['2026-07'].length, 1);
  });

  await run(async () => {
    const kv = memKV();
    await kv.setItem(archiveKeyForMonth('2026-06'), JSON.stringify([mkEntry('x', '2026-06-01')]));
    await kv.setItem('pantrychef:db', '{}');
    await replaceAllArchivedIntake(kv, {
      '2026-05': [mkEntry('m1', '2026-05-12')],
    });
    assert.deepEqual(await listArchivedMonths(kv), ['2026-05']);
    assert.equal(await kv.getItem('pantrychef:db'), '{}'); // untouched
  });

  console.log(`intakeArchive tests: ${passed} passed`);
})();
