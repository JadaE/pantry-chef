import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { parseRelease, resolveRelease, validCached, codeFromName } from '../src/updateParse';
import { parseSha256, bodySha256, timingSafeEqualHex, downloadVerifyInstall, InstallDeps, MSG_SECURITY, MSG_DOWNLOAD, MSG_UNVERIFIED } from '../src/apkIntegrity';
import { DOWNLOAD_RE, SHA256_RE, APP_PACKAGE, SIGNER_SHA256_PINS } from '../src/config';
const DOWNLOAD_PREFIX = 'https://github.com/Example-Owner/pantry-chef/releases/download/';
let n = 0; const t = (name: string, f: () => void) => { f(); n++; };
const ta = async (name: string, f: () => Promise<void>) => { await f(); n++; };
const H = 'a'.repeat(64), H2 = 'b'.repeat(64);
const dl = (v: string) => DOWNLOAD_PREFIX + 'v' + v + '/PantryChef-v' + v + '.apk';
const rel = (o: any = {}) => ({ tag_name: 'v0.0.8', html_url: 'https://github.com/Example-Owner/pantry-chef/releases/tag/v0.0.8', draft: false, prerelease: false, body: 'Faster scanner\nsha256: ' + H, assets: [{ name: 'PantryChef-v0.0.8.apk', browser_download_url: dl('0.0.8') }], ...o });
const P = (o: any = {}) => parseRelease(rel(o), DOWNLOAD_RE, SHA256_RE);
const U = (o: any = {}, side: string | null = null) => { const p = P(o); return p && resolveRelease(p, side); };
t('codeFromName', () => { assert.equal(codeFromName('v0.0.7'), 7); assert.equal(codeFromName('0.1.2'), 102); assert.equal(codeFromName('1.0.0'), 10000); assert.equal(codeFromName('v0.0.7-beta'), null); assert.equal(codeFromName(''), null); });
t('tag gives versionCode', () => { const u = U()!; assert.equal(u.versionCode, 8); assert.equal(u.versionName, '0.0.8'); assert.equal(u.apkUrl, dl('0.0.8')); assert.equal(u.notes, 'Faster scanner'); assert.equal(u.sha256, H); });
t('body versionCode wins and is removed from notes', () => { const u = U({ body: 'versionCode: 9\nFixes\nsha256: ' + H })!; assert.equal(u.versionCode, 9); assert.equal(u.notes, 'Fixes'); });
t('first .apk asset is used', () => { const u = U({ assets: [{ name: 'notes.txt', browser_download_url: DOWNLOAD_PREFIX + 'x/notes.txt' }, { name: 'a.apk', browser_download_url: DOWNLOAD_PREFIX + 'v0.0.8/a.apk' }, { name: 'b.apk', browser_download_url: DOWNLOAD_PREFIX + 'v0.0.8/b.apk' }] })!; assert.ok(u.apkUrl.endsWith('/a.apk')); });
t('no apk asset -> null', () => assert.equal(P({ assets: [] }), null));
t('foreign download host or repo -> null', () => { for (const u of ['https://evil.example/x.apk', 'https://github.com/someone/other-app/releases/download/v1/x.apk', 'https://github.com.evil.example/a/pantry-chef/releases/download/v1/x.apk', 'http://github.com/a/pantry-chef/releases/download/v1/x.apk']) assert.equal(P({ assets: [{ name: 'x.apk', browser_download_url: u }] }), null, u); });
t('draft/prerelease/garbage -> null', () => { assert.equal(P({ draft: true }), null); assert.equal(P({ prerelease: true }), null); assert.equal(parseRelease(null, DOWNLOAD_RE), null); assert.equal(parseRelease({ message: 'API rate limit exceeded' }, DOWNLOAD_RE), null); assert.equal(P({ tag_name: 'latest', body: '' }), null); });
t('cached old here.now value is rejected', () => { assert.equal(validCached({ versionCode: 6, versionName: '0.0.6', apkUrl: 'https://example.here.now/x/a.apk', notes: '', sha256: H }, DOWNLOAD_RE), null); assert.ok(validCached(U(), DOWNLOAD_RE)); });

// ---- sha256 publishing rules (fail closed) ----
t('parseSha256: bare, sha256sum lines, uppercase', () => {
  assert.equal(parseSha256(H), H); assert.equal(parseSha256(H + '\n'), H);
  assert.equal(parseSha256(H + '  PantryChef-v0.0.8.apk\n'), H); assert.equal(parseSha256(H + ' *PantryChef-v0.0.8.apk'), H);
  assert.equal(parseSha256('ABCDEF0123456789'.repeat(4)), 'abcdef0123456789'.repeat(4));
});
t('parseSha256: malformed rejected', () => {
  for (const bad of ['', '   ', 'a'.repeat(63), 'a'.repeat(65), 'g'.repeat(64), 'sha256: ' + H, H + ' ' + H, 'PantryChef.apk', H + '\n' + H2, H + '\nnot a hash'])
    assert.equal(parseSha256(bad), null, JSON.stringify(bad));
  assert.equal(parseSha256(H + '  x.apk\n' + H + ' *x.apk'), H); // same hash twice is fine
});
t('bodySha256: absent / ok / bad', () => {
  assert.deepEqual(bodySha256('no hash here'), { kind: 'absent' });
  assert.deepEqual(bodySha256('sha256: ' + H), { kind: 'ok', hex: H });
  assert.deepEqual(bodySha256('SHA256 = ' + H.toUpperCase() + '\n'), { kind: 'ok', hex: H });
  assert.deepEqual(bodySha256('sha256: ' + H + '\nsha256: ' + H), { kind: 'ok', hex: H });
  for (const bad of ['sha256: ' + 'a'.repeat(63), 'sha256: ' + 'a'.repeat(65), 'sha256: zz', 'sha256:', 'sha256: ' + H + ' extra', 'sha256: ' + H + '\nsha256: ' + H2]) assert.deepEqual(bodySha256(bad), { kind: 'bad' }, bad);
});
t('release without a sha256 is NOT installable', () => { assert.equal(U({ body: 'Faster scanner' }), null); assert.equal(U({ body: '' }), null); });
t('release with malformed sha256 is NOT installable', () => { for (const b of ['sha256: abc', 'sha256: ' + 'a'.repeat(63), 'sha256: ' + 'a'.repeat(65), 'sha256: ' + 'x'.repeat(64), 'sha256: ' + H + '\nsha256: ' + H2]) assert.equal(U({ body: b }), null, b); });
t('uppercase body hash is normalized to lowercase', () => { assert.equal(U({ body: 'sha256: ' + H.toUpperCase().replace(/A/g, 'A') })!.sha256, H); const u = U({ body: 'sha256: ' + 'ABCDEF0123456789'.repeat(4) })!; assert.equal(u.sha256, 'abcdef0123456789'.repeat(4)); });
t('sha256 line is stripped from notes', () => { assert.equal(U({ body: 'versionCode: 8\nsha256: ' + H + '\nNew stuff' })!.notes, 'New stuff'); });
const side = (name = 'PantryChef-v0.0.8.apk', url = dl('0.0.8') + '.sha256') => ({ name: name + '.sha256', browser_download_url: url });
const withSide = (o: any = {}, s = side()) => ({ assets: [{ name: 'PantryChef-v0.0.8.apk', browser_download_url: dl('0.0.8') }, s], ...o });
t('sidecar only (no body line) works; sidecar url is allowlisted', () => {
  const p = P(withSide({ body: 'Notes' }))!; assert.equal(p.sidecarUrl, dl('0.0.8') + '.sha256');
  assert.equal(resolveRelease(p, H + '  PantryChef-v0.0.8.apk\n')!.sha256, H);
});
t('sidecar listed but unreadable / malformed -> not installable', () => {
  const p = P(withSide({ body: 'sha256: ' + H }))!;
  assert.equal(resolveRelease(p, null), null); assert.equal(resolveRelease(p, ''), null); assert.equal(resolveRelease(p, 'a'.repeat(63)), null); assert.equal(resolveRelease(p, 'x'.repeat(5000)), null);
});
t('body and sidecar disagree -> not installable; agree (any case) -> ok', () => {
  const p = P(withSide({ body: 'sha256: ' + H }))!;
  assert.equal(resolveRelease(p, H2 + '  PantryChef-v0.0.8.apk'), null);
  assert.equal(resolveRelease(p, H.toUpperCase() + '  PantryChef-v0.0.8.apk')!.sha256, H);
});
t('sidecar from another host/path/name is ignored (not trusted, not fetched)', () => {
  for (const s of [side('PantryChef-v0.0.8.apk', 'https://evil.example/x.apk.sha256'), side('PantryChef-v0.0.8.apk', DOWNLOAD_PREFIX + 'v0.0.7/PantryChef-v0.0.8.apk.sha256'), side('other.apk')]) assert.equal(P(withSide({ body: 'sha256: ' + H }, s))!.sidecarUrl, null);
  assert.equal(U(withSide({ body: 'Notes' }, side('PantryChef-v0.0.8.apk', 'https://evil.example/x.apk.sha256'))), null); // and with no body hash there is no hash at all
});
t('cache: needs a well-formed sha256', () => {
  const ok = U()!; assert.ok(validCached(JSON.parse(JSON.stringify(ok)), DOWNLOAD_RE));
  const { sha256, ...old } = ok; assert.equal(validCached(old, DOWNLOAD_RE), null);
  assert.equal(validCached({ ...ok, sha256: H.toUpperCase() }, DOWNLOAD_RE), null); assert.equal(validCached({ ...ok, sha256: 'abc' }, DOWNLOAD_RE), null);
});
t('timingSafeEqualHex', () => { assert.ok(timingSafeEqualHex(H, H.toUpperCase())); assert.ok(!timingSafeEqualHex(H, H2)); assert.ok(!timingSafeEqualHex(H, H.slice(1))); assert.ok(!timingSafeEqualHex('', '')); assert.ok(!timingSafeEqualHex('zz', 'zz')); });
t('config: SHA256_RE accepts this repo sidecar only; pins look like sha256', () => {
  assert.ok(SHA256_RE.test(DOWNLOAD_PREFIX + 'v0.0.8/PantryChef-v0.0.8.apk.sha256'));
  for (const u of ['https://evil.example/pantry-chef/releases/download/v1/a.apk.sha256', 'https://github.com/o/other/releases/download/v1/a.apk.sha256', DOWNLOAD_PREFIX + 'v1/a.apk', DOWNLOAD_PREFIX + 'v1/a.sha256', 'http://github.com/o/pantry-chef/releases/download/v1/a.apk.sha256']) assert.ok(!SHA256_RE.test(u), u);
  assert.ok(!DOWNLOAD_RE.test(DOWNLOAD_PREFIX + 'v1/a.apk.sha256'));
  assert.equal(APP_PACKAGE, 'com.pantrychef.app'); assert.ok(SIGNER_SHA256_PINS.length >= 1 && SIGNER_SHA256_PINS.every(p => /^[0-9a-f]{64}$/.test(p)));
});

// ---- URL allow-list (Security Lead round 1, M1): no traversal, no '%', no dot-only segment, owner pinned to the release's html_url ----
const GH = 'https://github.com/';
const bad = (path: string, owner = 'Example-Owner') => GH + owner + '/pantry-chef/releases/download/' + path;
t('DOWNLOAD_RE: normal release asset accepted; traversal, encodings, dot segments, backslash, query, other paths rejected', () => {
  assert.ok(DOWNLOAD_RE.test(dl('0.0.8')));
  for (const u of [
    bad('v0.0.9/../../../../evil/x/raw/main/a.apk'), bad('v1/%2e%2e/a.apk'), bad('v1/%2E%2E/a.apk'), bad('v1/..%2Fa.apk'), bad('v1/%2F/a.apk'), bad('v1/%2f/a.apk'),
    bad('../a.apk'), bad('v1/..'), bad('./a.apk'), bad('v1/.apk'), bad('v1/...apk'), bad('v1/a\\b.apk'), bad('v1/a.apk?x=1'), bad('v1/a.apk#x'), bad('v1/a.apk\n'),
    bad('v1/a.APK'), bad('v1/sub/a.apk'), bad('v1/a.apk.sha256'), 'https://evil.example/Example-Owner/pantry-chef/releases/download/v1/a.apk',
    'http://github.com/Example-Owner/pantry-chef/releases/download/v1/a.apk', GH + 'Example-Owner/other/releases/download/v1/a.apk', ' ' + dl('0.0.8'),
  ]) assert.ok(!DOWNLOAD_RE.test(u), u);
});
t('SHA256_RE: same rules for the sidecar', () => {
  assert.ok(SHA256_RE.test(dl('0.0.8') + '.sha256'));
  for (const u of [
    bad('v0.0.9/../../../../evil/x/raw/main/a.apk.sha256'), bad('v1/%2e%2e/a.apk.sha256'), bad('v1/%2F/a.apk.sha256'), bad('../a.apk.sha256'), bad('v1/..'), bad('v1/..apk.sha256'),
    bad('v1/a\\b.apk.sha256'), bad('v1/a.apk'), dl('0.0.8') + '.sha256\n',
  ]) assert.ok(!SHA256_RE.test(u), u);
});
t('owner is pinned to the owner in the release html_url', () => {
  assert.equal(U()!.owner, 'example-owner');
  // asset from another owner's pantry-chef repo
  assert.equal(P({ assets: [{ name: 'x.apk', browser_download_url: GH + 'Evil/pantry-chef/releases/download/v0.0.8/x.apk' }] }), null);
  assert.equal(P({ assets: [{ name: 'x.apk', browser_download_url: GH + 'example-owner2/pantry-chef/releases/download/v0.0.8/x.apk' }] }), null);
  // owner comparison is case-insensitive (GitHub logins are)
  assert.ok(P({ html_url: 'https://github.com/EXAMPLE-OWNER/pantry-chef/releases/tag/v0.0.8' }));
  // missing / foreign / malformed html_url fails closed
  for (const h of [undefined, '', 'https://evil.example/Example-Owner/pantry-chef/releases/tag/v0.0.8', GH + 'Example-Owner/other/releases/tag/v0.0.8', GH + 'Example-Owner/pantry-chef/releases/tag/../../x', 42])
    assert.equal(P({ html_url: h }), null, String(h));
});
t('traversal asset URL is not a release even with a valid hash', () => {
  assert.equal(P({ assets: [{ name: 'a.apk', browser_download_url: bad('v0.0.9/../../../../evil/x/raw/main/a.apk') }] }), null);
  assert.equal(P({ assets: [{ name: 'a.apk', browser_download_url: bad('v1/%2e%2e/a.apk') }] }), null);
});
t('cache: owner must be present and match the URL owner', () => {
  const ok = U()!; assert.ok(validCached(JSON.parse(JSON.stringify(ok)), DOWNLOAD_RE));
  const { owner, ...noOwner } = ok; assert.equal(validCached(noOwner, DOWNLOAD_RE), null);
  assert.equal(validCached({ ...ok, owner: 'evil' }, DOWNLOAD_RE), null);
  assert.equal(validCached({ ...ok, apkUrl: bad('v0.0.8/../../../../evil/x/raw/main/a.apk') }, DOWNLOAD_RE), null);
});
// ---- download -> hash -> pin -> install flow, with stubbed natives ----
const bytes = Buffer.from('fixture apk bytes');
const GOOD = createHash('sha256').update(bytes).digest('hex');
const POLICY = { downloadRe: DOWNLOAD_RE, packageName: APP_PACKAGE, signerPins: SIGNER_SHA256_PINS };
function mk(over: Partial<InstallDeps> & { content?: Buffer } = {}) {
  const calls: string[] = []; const logs: string[] = []; const files = new Set<string>();
  const deps: InstallDeps = {
    cleanup: () => { calls.push('cleanup'); },
    download: async () => { calls.push('download'); files.add('/c/update-1.apk'); return '/c/update-1.apk'; },
    sha256File: async () => { calls.push('hash'); return createHash('sha256').update(over.content ?? bytes).digest('hex'); },
    archiveInfo: async () => { calls.push('archive'); return { packageName: APP_PACKAGE, signers: [SIGNER_SHA256_PINS[0].toUpperCase()] }; },
    installApk: async () => { calls.push('install'); },
    deleteFile: (p) => { calls.push('delete'); files.delete(p); },
    log: (e, d) => { logs.push(e + (d ? ' ' + d : '')); },
    ...over,
  };
  return { deps, calls, logs, files };
}
const info = (sha256 = GOOD, apkUrl = dl('0.0.9'), owner = 'example-owner') => ({ apkUrl, sha256, owner });
(async () => {
  await ta('match: installer is reached and the file is kept', async () => { const m = mk(); const r = await downloadVerifyInstall(info(), m.deps, POLICY); assert.deepEqual(r, { ok: true }); assert.deepEqual(m.calls, ['cleanup', 'download', 'hash', 'archive', 'install']); assert.ok(m.files.has('/c/update-1.apk')); assert.ok(m.logs.includes('apk_hash_ok')); });
  await ta('a non-normalized (uppercase) hash is refused before any download', async () => { const m = mk(); assert.equal((await downloadVerifyInstall({ apkUrl: dl('0.0.9'), sha256: GOOD.toUpperCase() }, m.deps, POLICY)).ok, false); }); // callers pass the normalized (lowercase) hash; uppercase never reaches here
  await ta('mismatch: deleted, installer never called, security message, only 8 chars logged', async () => { const m = mk({ content: Buffer.from('tampered') }); const r = await downloadVerifyInstall(info(), m.deps, POLICY); assert.deepEqual(r, { ok: false, kind: 'security', message: MSG_SECURITY }); assert.ok(!m.calls.includes('install') && !m.calls.includes('archive')); assert.equal(m.files.size, 0); const l = m.logs.find(x => x.startsWith('apk_hash_mismatch'))!; assert.ok(l && !l.includes(GOOD)); });
  await ta('wrong package name: deleted, no install', async () => { const m = mk({ archiveInfo: async () => ({ packageName: 'com.other.app', signers: [SIGNER_SHA256_PINS[0]] }) }); const r = await downloadVerifyInstall(info(), m.deps, POLICY); assert.equal(r.ok, false); assert.ok(!m.calls.includes('install')); assert.equal(m.files.size, 0); });
  await ta('wrong / missing / extra signing cert: deleted, no install', async () => { for (const signers of [['c'.repeat(64)], [], [SIGNER_SHA256_PINS[0], 'c'.repeat(64)]]) { const m = mk({ archiveInfo: async () => ({ packageName: APP_PACKAGE, signers }) }); const r = await downloadVerifyInstall(info(), m.deps, POLICY); assert.equal(r.ok === false && r.kind, 'security'); assert.ok(!m.calls.includes('install')); assert.equal(m.files.size, 0); } });
  await ta('unreadable archive: deleted, no install', async () => { const m = mk({ archiveInfo: async () => { throw new Error('x'); } }); assert.equal((await downloadVerifyInstall(info(), m.deps, POLICY)).ok, false); assert.ok(!m.calls.includes('install')); assert.equal(m.files.size, 0); });
  await ta('download throws: download message, nothing installed', async () => { const m = mk({ download: async () => { throw new Error('net'); } }); const r = await downloadVerifyInstall(info(), m.deps, POLICY); assert.deepEqual(r, { ok: false, kind: 'download', message: MSG_DOWNLOAD }); assert.ok(!m.calls.includes('install')); });
  await ta('hashing fails (partial file): deleted, no install', async () => { const m = mk({ sha256File: async () => { throw new Error('io'); } }); const r = await downloadVerifyInstall(info(), m.deps, POLICY); assert.equal(r.ok === false && r.kind, 'download'); assert.equal(m.files.size, 0); assert.ok(!m.calls.includes('install')); });
  await ta('installer failure: file deleted, installer message', async () => { const m = mk({ installApk: async () => { throw new Error('x'); } }); const r = await downloadVerifyInstall(info(), m.deps, POLICY); assert.equal(r.ok === false && r.kind, 'installer'); assert.equal(m.files.size, 0); });
  await ta('refuses without a valid hash or with a foreign url: nothing is downloaded', async () => { for (const i of [info('abc'), info(''), info(null as any), info(GOOD, 'https://evil.example/x.apk'), info(GOOD, 'https://example.here.now/a.apk'), info(GOOD, dl('0.0.9') + '.sha256')]) { const m = mk(); const r = await downloadVerifyInstall(i, m.deps, POLICY); assert.deepEqual(r, { ok: false, kind: 'unverified', message: MSG_UNVERIFIED }); assert.deepEqual(m.calls, []); } });
  await ta('download refuses when the URL owner differs from the pinned owner (or owner missing)', async () => { for (const o of ['evil', '', 'Example-Owner', undefined as any]) { const m = mk(); const r = await downloadVerifyInstall({ apkUrl: dl('0.0.9'), sha256: GOOD, owner: o }, m.deps, POLICY); assert.equal(r.ok, false, String(o)); assert.deepEqual(m.calls, []); } });
  await ta('phases are reported in order', async () => { const m = mk(); const ph: string[] = []; await downloadVerifyInstall(info(), m.deps, POLICY, p => ph.push(p)); assert.deepEqual(ph, ['downloading', 'verifying']); });
  console.log('update tests: ' + n + ' passed');
})();
