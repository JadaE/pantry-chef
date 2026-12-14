// Tiny native helpers for the in-app updater (see src/apkIntegrity.ts): hash a downloaded APK natively (64 KiB chunks, never loaded into JS),
// read its package name + signing certificate, and hand it to Android's installer. Android only; absent = the updater refuses to install.
import { requireOptionalNativeModule } from 'expo-modules-core';
type Native = { sha256File(path: string): Promise<string>; archiveInfo(path: string): Promise<{ packageName: string; signers: string[] }>; installApk(path: string): Promise<void> };
const Native = requireOptionalNativeModule<Native>('ApkIntegrity');
export const apkIntegrityAvailable = !!Native;
const need = (): Native => { if (!Native) throw new Error('Update installer is not available in this build.'); return Native; };
export const sha256File = (path: string) => need().sha256File(path);
export const archiveInfo = (path: string) => need().archiveInfo(path);
export const installApk = (path: string) => need().installApk(path);
