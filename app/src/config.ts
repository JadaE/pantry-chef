// The ONE place app code reads where updates come from.
// Since v0.0.7 (public "store version") the app has NO deploy-specific or secret values compiled in: the update check reads the
// PUBLIC GitHub Releases API of the app's public source repo. Nothing from config.local.json (keystore password, site slug, install
// or update-channel paths) is bundled; build-apk.sh no longer generates src/generated/appconfig.json and tools/apk-leak-check.sh
// fails the build if any old private-site value shows up in the APK.
// The repo is addressed by its numeric GitHub id (stable across renames/transfers, and keeps account names out of the app).
// Look it up with: gh api repos/<owner>/<repo> --jq .id
export const UPDATE_REPO_ID = 1435278186;
/** Public, unauthenticated endpoint: newest non-draft, non-prerelease release. */
export const UPDATE_URL = `https://api.github.com/repositories/${UPDATE_REPO_ID}/releases/latest`;
/** A download link must be a release asset of a repo named pantry-chef on github.com (it comes from the API answer above).
 *  The tag and file-name segments are limited to [A-Za-z0-9._-], so there is no '/', '%', '?', '#', backslash or whitespace to
 *  escape the release path with, and a segment that is only dots (".", "..", "...") is rejected. The owner segment is any GitHub
 *  login here (the owner name is deliberately not compiled in); parseRelease pins it to the owner in the release's own html_url. */
const TAG_OK = (seg: string) => !/^\.+$/.test(seg);
const PATH_RE = /^https:\/\/github\.com\/([A-Za-z0-9-]{1,39})\/pantry-chef\/releases\/download\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)\.(apk|apk\.sha256)$/;
function pathOk(url: string, kind: 'apk' | 'sha'): boolean {
  const m = PATH_RE.exec(url);
  return !!m && m[4] === (kind === 'apk' ? 'apk' : 'apk.sha256') && TAG_OK(m[2]) && TAG_OK(m[3]);
}
/** Same call shape as the old regex (.test), so callers are unchanged. */
export const DOWNLOAD_RE = { test: (url: string) => pathOk(String(url), 'apk') };
export const SHA256_RE = { test: (url: string) => pathOk(String(url), 'sha') };
/** The optional checksum file next to the APK ("<apk name>.sha256"): same repo, same release download path, same rules. */
/** The release page URL GitHub returns with the release (html_url); group 1 is the owner login. Used to pin the download owner. */
export const RELEASE_PAGE_RE = /^https:\/\/github\.com\/([A-Za-z0-9-]{1,39})\/pantry-chef\/releases\/tag\/[A-Za-z0-9._-]+$/;
/** Owner login of a download / sidecar URL that already passed DOWNLOAD_RE / SHA256_RE (lower-cased), else null. */
export function downloadOwner(url: string): string | null {
  const m = /^https:\/\/github\.com\/([A-Za-z0-9-]{1,39})\//.exec(url);
  return m ? m[1].toLowerCase() : null;
}
/** An update is only handed to Android's installer if the downloaded APK is this package and signed by this release certificate.
 *  The SHA-256 of the public signing certificate (it is visible in every release APK; it is not the key). Changing the signing key means shipping a new pin first. */
export const APP_PACKAGE = 'com.pantrychef.app';
export const SIGNER_SHA256_PINS = ['6591001c521a483599d8bc08f21459a5800ab222de689ddd305ceb1435d5b920'];
