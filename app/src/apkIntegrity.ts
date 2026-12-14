import { downloadOwner } from './config';
// Pure helpers for verifying a downloaded update APK (no React Native imports, so tests run them with tsx).
// Design (JC-37 / JC-421): the release must publish a sha256; the app downloads the APK itself, hashes the bytes on the phone,
// compares, checks the package name and signing certificate, and only then hands the local file to Android's installer.
// Any failure deletes the file and never installs. There is no fallback to opening the URL in a browser.

export const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

/** Accepts a bare 64-hex hash or a sha256sum line ("<hex>  name" / "<hex> *name"). Returns lowercase hex, or null if empty, malformed, or ambiguous. */
export function parseSha256(text: string): string | null {
  const found = new Set<string>();
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const m = /^([0-9a-fA-F]{64})(?:[ \t]+\*?[^\s]+)?$/.exec(line);
    if (!m) return null; // a non-empty line that isn't a hash line = malformed
    if (/^\*?[0-9a-fA-F]{64}$/.test(line.slice(64).trim())) return null; // a second hash where the file name should be
    found.add(m[1].toLowerCase());
  }
  return found.size === 1 ? [...found][0] : null;
}

/** Reads "sha256: <hex>" line(s) from a release body. Returns {absent} when there is none, {bad} when a line is malformed or two lines disagree. */
export function bodySha256(body: string): { kind: 'absent' } | { kind: 'bad' } | { kind: 'ok'; hex: string } {
  const lines = [...String(body ?? '').matchAll(/^[ \t]*sha-?256[ \t]*[:=][ \t]*(.*)$/gim)];
  if (!lines.length) return { kind: 'absent' };
  const hs = new Set<string>();
  for (const l of lines) {
    const m = /^[`'"*]*([0-9a-fA-F]{64})[`'"*]*[ \t]*$/.exec(l[1].trim());
    if (!m) return { kind: 'bad' };
    hs.add(m[1].toLowerCase());
  }
  return hs.size === 1 ? { kind: 'ok', hex: [...hs][0] } : { kind: 'bad' };
}

/** Constant-time compare of two hex strings (case-insensitive). Different length or non-hex = false. */
export function timingSafeEqualHex(a: string, b: string): boolean {
  const x = String(a ?? '').toLowerCase(), y = String(b ?? '').toLowerCase();
  if (x.length !== y.length || x.length === 0 || !/^[0-9a-f]+$/.test(x) || !/^[0-9a-f]+$/.test(y)) return false;
  let d = 0;
  for (let i = 0; i < x.length; i++) d |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return d === 0;
}

export const MSG_UNVERIFIED = "The latest release couldn't be verified. Try again later.";
export const MSG_SECURITY = 'This update failed a security check and was discarded. It was not installed.';
export const MSG_DOWNLOAD = 'Download failed. Check your connection and try again.';
export const MSG_INSTALLER = "Couldn't open Android's installer. Try again.";

export type InstallDeps = {
  /** Deletes earlier update-*.apk files in the app cache. */
  cleanup(): Promise<void> | void;
  /** Downloads the APK into the app cache and returns the local file path. May throw. */
  download(url: string): Promise<string>;
  /** Streams the file through SHA-256 natively and returns lowercase hex. */
  sha256File(path: string): Promise<string>;
  /** Package name and signing-certificate SHA-256s of the (not yet installed) APK. */
  archiveInfo(path: string): Promise<{ packageName: string; signers: string[] }>;
  /** Launches Android's package installer on the local file. */
  installApk(path: string): Promise<void>;
  deleteFile(path: string): Promise<void> | void;
  log?(event: string, detail?: string): void;
};
export type UrlAllow = { test(url: string): boolean };
export type InstallPolicy = { downloadRe: UrlAllow; packageName: string; signerPins: string[] };
export type InstallResult = { ok: true } | { ok: false; kind: 'unverified' | 'security' | 'download' | 'installer'; message: string };

/** Download -> hash -> package/cert pin -> installer. The file is deleted on any failure before the installer is launched. */
export async function downloadVerifyInstall(
  info: { apkUrl: string; sha256: string; owner: string }, deps: InstallDeps, policy: InstallPolicy, onPhase?: (p: 'downloading' | 'verifying') => void,
): Promise<InstallResult> {
  const log = (e: string, d?: string) => { try { deps.log?.(e, d); } catch {} };
  if (!policy.downloadRe.test(info.apkUrl) || downloadOwner(info.apkUrl) !== String(info.owner ?? '') || !SHA256_HEX_RE.test(String(info.sha256 ?? ''))) { log('apk_hash_missing'); return { ok: false, kind: 'unverified', message: MSG_UNVERIFIED }; }
  let path: string | null = null;
  const drop = async () => { if (path) { try { await deps.deleteFile(path); } catch {} } };
  try {
    try { await deps.cleanup(); } catch {}
    onPhase?.('downloading');
    try { path = await deps.download(info.apkUrl); } catch (e) { log('apk_download_failed'); return { ok: false, kind: 'download', message: MSG_DOWNLOAD }; }
    onPhase?.('verifying');
    let got = '';
    try { got = String(await deps.sha256File(path)); } catch { log('apk_download_incomplete'); await drop(); return { ok: false, kind: 'download', message: MSG_DOWNLOAD }; }
    if (!timingSafeEqualHex(got, info.sha256)) { log('apk_hash_mismatch', `expected ${info.sha256.slice(0, 8)} got ${got.slice(0, 8)}`); await drop(); return { ok: false, kind: 'security', message: MSG_SECURITY }; }
    let meta: { packageName: string; signers: string[] };
    try { meta = await deps.archiveInfo(path); } catch { log('apk_cert_mismatch', 'unreadable'); await drop(); return { ok: false, kind: 'security', message: MSG_SECURITY }; }
    const pins = policy.signerPins.map(p => p.toLowerCase());
    const signers = (Array.isArray(meta?.signers) ? meta.signers : []).map(s => String(s).toLowerCase());
    if (meta?.packageName !== policy.packageName || !signers.length || !signers.every(s => pins.includes(s))) { log('apk_cert_mismatch'); await drop(); return { ok: false, kind: 'security', message: MSG_SECURITY }; }
    log('apk_hash_ok');
    try { await deps.installApk(path); } catch { await drop(); return { ok: false, kind: 'installer', message: MSG_INSTALLER }; }
    return { ok: true }; // the file stays in the cache until the next cleanup (the installer is reading it)
  } catch { await drop(); return { ok: false, kind: 'download', message: MSG_DOWNLOAD }; }
}
