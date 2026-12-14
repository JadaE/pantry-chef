// "Update available" check: GET the public GitHub "latest release" of the app's public repo (see config.ts). Nothing about the
// user is sent (plain unauthenticated GET). Offline, rate-limited (403/429) or malformed answers fail quietly unless the user
// tapped "Check for updates".
// v0.0.9: a release is only offered when it publishes a sha256 of its APK (release body line and/or a sibling .sha256 asset).
// Tapping Download no longer opens a browser: the app downloads the APK to its own cache, hashes it on the phone, checks the package
// name + signing certificate, then opens Android's installer on the local file. Any mismatch deletes the file and installs nothing.
import { VERSION_CODE } from './version';
import { UPDATE_URL, DOWNLOAD_RE, SHA256_RE, APP_PACKAGE, SIGNER_SHA256_PINS } from './config';
import { loadSetting, saveSetting } from './store';
import { parseRelease, resolveRelease, validCached, UpdateInfo } from './updateParse';
import { downloadVerifyInstall, InstallResult } from './apkIntegrity';
import { Directory, File, Paths } from 'expo-file-system';
import { sha256File, archiveInfo, installApk } from '../modules/apk-integrity';
export type { UpdateInfo } from './updateParse';
export type { InstallResult } from './apkIntegrity';
const HOUR = 3600000;
const toPath = (uri: string) => decodeURI(uri.replace(/^file:\/\//, ''));
/** Fetch with a timeout. */
async function get(url: string, headers: Record<string, string>, ms = 15000): Promise<Response> {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), ms);
  try { return await fetch(url, { method: 'GET', headers, signal: ctl.signal }); } finally { clearTimeout(t); }
}
function cleanupOldApks() {
  try { const d = new Directory(Paths.cache); for (const f of d.list()) if (f instanceof File && /^update-.*\.apk$/.test(f.name)) { try { f.delete(); } catch {} } } catch {}
}
/** Returns {info: newer release or null, latest, unverified}. Throttled to once per 6h unless force. Throws only when force.
 *  unverified = versionName of a newer release that was NOT offered because it has no valid sha256 (or the hashes disagree). */
export async function checkForUpdate(force = false): Promise<{ info: UpdateInfo | null; latest: UpdateInfo | null; checkedAt: number; unverified?: string }> {
  const last = Number((await loadSetting('upd:lastCheck')) || 0);
  if (!force && Date.now() - last < 6 * HOUR) {
    let c: UpdateInfo | null = null;
    try { c = validCached(JSON.parse((await loadSetting('upd:latest')) || 'null'), DOWNLOAD_RE); } catch {}
    if (c) return { info: c.versionCode > VERSION_CODE ? c : null, latest: c, checkedAt: last };
    // no usable cached release (none yet, or saved by an older version without a hash): fall through and ask GitHub again
  }
  try {
    const r = await get(UPDATE_URL, { Accept: 'application/vnd.github+json', 'User-Agent': 'PantryChef' });
    if (r.status === 404) { // no published release yet: treat as up to date
      const now = Date.now(); await saveSetting('upd:lastCheck', String(now)); return { info: null, latest: null, checkedAt: now };
    }
    if (!r.ok) throw new Error('HTTP ' + r.status); // 403/429 = rate limited
    const p = parseRelease(await r.json(), DOWNLOAD_RE, SHA256_RE);
    if (!p) throw new Error('Bad release');
    let side: string | null = null;
    if (p.sidecarUrl) {
      try { const sr = await get(p.sidecarUrl, { 'User-Agent': 'PantryChef' }); if (sr.ok) side = (await sr.text()).slice(0, 5000); } catch { side = null; }
    }
    const j = resolveRelease(p, side);
    const now = Date.now();
    await saveSetting('upd:lastCheck', String(now));
    if (!j) { // fail closed: never offer a release without a verifiable hash
      await saveSetting('upd:latest', 'null');
      return { info: null, latest: null, checkedAt: now, unverified: p.versionCode > VERSION_CODE ? p.versionName : undefined };
    }
    await saveSetting('upd:latest', JSON.stringify(j));
    if (j.versionCode <= VERSION_CODE) cleanupOldApks(); // already updated: drop the downloaded installer
    return { info: j.versionCode > VERSION_CODE ? j : null, latest: j, checkedAt: now };
  } catch (e) {
    if (force) throw e;
    return { info: null, latest: null, checkedAt: last };
  }
}
/** Download, verify (sha256 + package + signing cert), then open Android's installer. Never opens a browser. */
export function downloadAndInstall(info: UpdateInfo, onPhase?: (p: 'downloading' | 'verifying') => void): Promise<InstallResult> {
  return downloadVerifyInstall(info, {
    cleanup: cleanupOldApks,
    download: async (url) => { const f = await File.downloadFileAsync(url, new File(Paths.cache, `update-${Date.now()}.apk`), { idempotent: true }); return toPath(f.uri); },
    sha256File, archiveInfo, installApk,
    deleteFile: (p) => { try { const f = new File('file://' + p); if (f.exists) f.delete(); } catch {} },
    log: (e, d) => console.warn(e, d ?? ''), // event names + first 8 hex chars only; never full hashes
  }, { downloadRe: DOWNLOAD_RE, packageName: APP_PACKAGE, signerPins: SIGNER_SHA256_PINS }, onPhase);
}
export async function dismissed() { return Number((await loadSetting('upd:dismissed')) || 0); }
export async function dismiss(code: number) { await saveSetting('upd:dismissed', String(code)); }
