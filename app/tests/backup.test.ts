import assert from 'node:assert/strict';
import { emptyDB, type IntakeEntry } from '../src/types';
import { BACKUP_FORMAT, BACKUP_VERSION, MAX_BACKUP_BYTES, exportBackupJSON, parseBackupJSON } from '../src/backup';
import { VERSION_NAME } from '../src/version';

let passed = 0;
const test = (fn: () => void) => { fn(); passed++; };

const sampleEntry = (id: string, at: number): IntakeEntry => ({
  id,
  at,
  profileId: null,
  meal: 'dinner',
  label: 'Soup',
  amountText: '1 bowl',
  servings: 1,
  calories: 250,
  nutrients: {},
  hasNutrition: true,
});

test(() => {
  const db = emptyDB();
  db.items.push({
    id: 'it1',
    name: 'Oats',
    category: 'Pantry',
    quantity: 1,
    unit: 'box',
    percentLeft: 80,
    expiresOn: '2027-01-01',
    purchasedOn: '2026-12-01',
    notes: '',
    photoUri: null,
    createdAt: 1000,
    updatedAt: 1000,
  });
  db.intake.push(sampleEntry('in1', 1766000000000));
  const archived = { '2026-07': [sampleEntry('arc1', 1752000000000)] };
  const raw = exportBackupJSON(db, archived, new Date('2026-12-21T00:00:00.000Z'));
  const obj = JSON.parse(raw);
  assert.equal(obj.format, BACKUP_FORMAT);
  assert.equal(obj.backupVersion, BACKUP_VERSION);
  assert.equal(obj.appVersion, VERSION_NAME);

  const parsed = parseBackupJSON(raw);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(parsed.db.items.length, 1);
  assert.equal(parsed.db.items[0].name, 'Oats');
  assert.equal(parsed.db.intake.length, 1);
  assert.equal(parsed.archivedIntake['2026-07']?.length, 1);
  assert.equal(parsed.archivedIntake['2026-07'][0].id, 'arc1');
});

test(() => {
  const r = parseBackupJSON('');
  assert.equal(r.ok, false);
});

test(() => {
  const r = parseBackupJSON('{not valid json');
  assert.equal(r.ok, false);
});

test(() => {
  const huge = '{"format":"pantry-chef-backup","pad":"' + 'a'.repeat(MAX_BACKUP_BYTES + 10) + '"}';
  const r = parseBackupJSON(huge);
  assert.equal(r.ok, false);
  if (!r.ok) assert.match(r.error, /too large/i);
});

test(() => {
  const protoPayload = '{"format":"pantry-chef-backup","backupVersion":1,"db":{"items":[],"__proto__":{"polluted":true}}}';
  const r = parseBackupJSON(protoPayload);
  assert.equal(r.ok, false);
  if (!r.ok) assert.match(r.error, /disallowed key/i);
});

test(() => {
  const ctorPayload = '{"format":"pantry-chef-backup","backupVersion":1,"db":{"items":[{"id":"1","name":"X","constructor":{}}]}}';
  const r = parseBackupJSON(ctorPayload);
  assert.equal(r.ok, false);
  if (!r.ok) assert.match(r.error, /disallowed key/i);
});

test(() => {
  const r = parseBackupJSON(JSON.stringify({ format: 'other-app', backupVersion: 1, db: { items: [] } }));
  assert.equal(r.ok, false);
});

test(() => {
  const r = parseBackupJSON(JSON.stringify({ format: BACKUP_FORMAT, backupVersion: 99, db: { items: [] } }));
  assert.equal(r.ok, false);
});

test(() => {
  const r = parseBackupJSON(JSON.stringify({ format: BACKUP_FORMAT, backupVersion: 1, db: { items: [{ bad: true }] } }));
  assert.equal(r.ok, false);
});

test(() => {
  const r = parseBackupJSON(JSON.stringify({
    format: BACKUP_FORMAT,
    backupVersion: 1,
    db: { items: [] },
    archivedIntake: { 'not-a-month': [] },
  }));
  assert.equal(r.ok, false);
});

console.log(`backup tests: ${passed} passed`);
