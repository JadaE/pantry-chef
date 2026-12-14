// Pure parsing for the update check (no React Native imports, so tests can run it with tsx).
// Source: GitHub "latest release" JSON. Convention (enforced by build-apk.sh): versionCode = major*10000 + minor*100 + patch,
// so a tag vX.Y.Z alone gives the versionCode. A "versionCode: N" line in the release body, if present, wins.
// v0.0.9: a release is only INSTALLABLE when it publishes a sha256 of the APK: a "sha256: <64 hex>" line in the body and/or a sibling
// "<apk name>.sha256" asset (sha256sum format). If both exist they must agree. No valid hash = not offered (fail closed).
import { bodySha256, parseSha256, SHA256_HEX_RE } from './apkIntegrity';
import { RELEASE_PAGE_RE, downloadOwner } from './config';
export type UrlAllow = { test(url: string): boolean };
/** A release that passed hash resolution: safe to offer. sha256 is lowercase hex. */
export type UpdateInfo = { versionCode: number; versionName: string; apkUrl: string; notes: string; sha256: string; owner: string };
/** What the release JSON says, before the optional sidecar has been fetched. */
export type ParsedRelease = { versionCode: number; versionName: string; apkUrl: string; notes: string; owner: string; bodySha256: string | null; hashBad: boolean; sidecarUrl: string | null };

export function codeFromName(name: string): number | null {
  const m = /^v?(\d{1,3})\.(\d{1,2})\.(\d{1,2})$/.exec(String(name || '').trim());
  return m ? Number(m[1]) * 10000 + Number(m[2]) * 100 + Number(m[3]) : null;
}

/** Turns a GitHub release object into a ParsedRelease, or null if it isn't a usable release of this app. shaRe allowlists the sidecar URL. */
export function parseRelease(j: any, dl: UrlAllow, shaRe?: UrlAllow): ParsedRelease | null {
  if (!j || typeof j !== 'object' || j.draft || j.prerelease) return null;
  const tag = typeof j.tag_name === 'string' ? j.tag_name.trim() : '';
  const fromTag = codeFromName(tag);
  const body = typeof j.body === 'string' ? j.body : '';
  const bm = /versionCode\s*[:=]\s*(\d{1,9})\b/i.exec(body);
  const versionCode = bm ? Number(bm[1]) : fromTag;
  if (versionCode == null || !Number.isInteger(versionCode) || versionCode <= 0) return null;
  const assets: any[] = Array.isArray(j.assets) ? j.assets : [];
  const asset = assets.find((a: any) => a && typeof a.name === 'string' && /\.apk$/i.test(a.name) && typeof a.browser_download_url === 'string');
  if (!asset || !dl.test(asset.browser_download_url)) return null; // only ever open this repo's own release downloads
  const apkUrl: string = asset.browser_download_url;
  // Owner pin: the asset must belong to the same owner as the release page GitHub returned for this repo id. The owner name is not
  // compiled into the app; it comes from the API answer. No usable html_url = not a usable release (fail closed).
  const pm = typeof j.html_url === 'string' ? RELEASE_PAGE_RE.exec(j.html_url) : null;
  if (!pm) return null;
  const owner = pm[1].toLowerCase();
  if (downloadOwner(apkUrl) !== owner) return null;
  const side = shaRe ? assets.find((a: any) => a && a.name === asset.name + '.sha256' && typeof a.browser_download_url === 'string' && a.browser_download_url === apkUrl + '.sha256' && shaRe.test(a.browser_download_url)) : undefined;
  const hb = bodySha256(body);
  const notes = body.replace(/^.*versionCode\s*[:=]\s*\d+.*$/gim, '').replace(/^[ \t]*sha-?256[ \t]*[:=].*$/gim, '').replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').trim().slice(0, 400);
  return {
    versionCode, versionName: (tag.replace(/^v/, '') || String(versionCode)).slice(0, 20), apkUrl, notes, owner,
    bodySha256: hb.kind === 'ok' ? hb.hex : null, hashBad: hb.kind === 'bad', sidecarUrl: side ? apkUrl + '.sha256' : null,
  };
}

/** Final hash decision. sidecarText = the fetched sidecar (null if there is none or it couldn't be fetched). Returns null = NOT installable. */
export function resolveRelease(p: ParsedRelease, sidecarText: string | null): UpdateInfo | null {
  if (p.hashBad) return null;
  let side: string | null = null;
  if (p.sidecarUrl) {
    if (sidecarText == null || sidecarText.length > 4096) return null; // listed but unreadable: can't confirm, so don't offer
    side = parseSha256(sidecarText);
    if (!side) return null;
  }
  if (p.bodySha256 && side && p.bodySha256 !== side) return null; // disagreeing hashes = unusable
  const sha256 = side ?? p.bodySha256;
  if (!sha256 || !SHA256_HEX_RE.test(sha256)) return null;
  return { versionCode: p.versionCode, versionName: p.versionName, apkUrl: p.apkUrl, notes: p.notes, sha256, owner: p.owner };
}

/** Re-validates a cached UpdateInfo (cache may hold a value saved by an older version: old private site, or no sha256 yet). */
export function validCached(j: any, dl: UrlAllow): UpdateInfo | null {
  if (!j || !Number.isInteger(j.versionCode) || typeof j.apkUrl !== 'string' || typeof j.versionName !== 'string') return null;
  if (!dl.test(j.apkUrl)) return null;
  if (typeof j.sha256 !== 'string' || !SHA256_HEX_RE.test(j.sha256)) return null;
  // owner pin survives caching: the cached owner must be the owner in the cached URL (older caches have no owner: dropped, re-checked online)
  if (typeof j.owner !== 'string' || !/^[a-z0-9-]{1,39}$/.test(j.owner) || downloadOwner(j.apkUrl) !== j.owner) return null;
  return { versionCode: j.versionCode, versionName: j.versionName.slice(0, 20), apkUrl: j.apkUrl, notes: String(j.notes || '').slice(0, 400), sha256: j.sha256, owner: j.owner };
}
