package com.pantrychef.apkintegrity

import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.content.FileProvider
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.io.FileInputStream
import java.security.MessageDigest

class ApkIntegrityModule : Module() {
  // Only ever touch update-*.apk files inside this app's own cache folder.
  private fun updateFile(path: String): File {
    val ctx = appContext.reactContext ?: throw CodedException("NO_CONTEXT", "No context", null)
    val f = File(path).canonicalFile
    val cache = ctx.cacheDir.canonicalFile
    if (f.parentFile != cache || !f.name.startsWith("update-") || !f.name.endsWith(".apk") || !f.isFile)
      throw CodedException("BAD_PATH", "Not an update file", null)
    return f
  }

  private fun hex(b: ByteArray) = b.joinToString("") { "%02x".format(it) }

  override fun definition() = ModuleDefinition {
    Name("ApkIntegrity")

    AsyncFunction("sha256File") { path: String ->
      val md = MessageDigest.getInstance("SHA-256")
      FileInputStream(updateFile(path)).use { s ->
        val buf = ByteArray(65536)
        while (true) { val n = s.read(buf); if (n < 0) break; md.update(buf, 0, n) }
      }
      hex(md.digest())
    }

    AsyncFunction("archiveInfo") { path: String ->
      val ctx = appContext.reactContext ?: throw CodedException("NO_CONTEXT", "No context", null)
      val f = updateFile(path)
      val pm = ctx.packageManager
      val sigs: Array<android.content.pm.Signature>?
      val pkg: String?
      if (Build.VERSION.SDK_INT >= 28) {
        val pi = pm.getPackageArchiveInfo(f.absolutePath, PackageManager.GET_SIGNING_CERTIFICATES)
        pkg = pi?.packageName
        val si = pi?.signingInfo
        sigs = si?.apkContentsSigners
      } else {
        @Suppress("DEPRECATION")
        val pi = pm.getPackageArchiveInfo(f.absolutePath, PackageManager.GET_SIGNATURES)
        pkg = pi?.packageName
        @Suppress("DEPRECATION")
        sigs = pi?.signatures
      }
      val out = ArrayList<String>()
      sigs?.forEach { out.add(hex(MessageDigest.getInstance("SHA-256").digest(it.toByteArray()))) }
      mapOf("packageName" to (pkg ?: ""), "signers" to out)
    }

    AsyncFunction("installApk") { path: String ->
      val ctx = appContext.reactContext ?: throw CodedException("NO_CONTEXT", "No context", null)
      val f = updateFile(path)
      // expo-file-system's FileProvider already exposes the cache folder.
      val uri = FileProvider.getUriForFile(ctx, ctx.packageName + ".FileSystemFileProvider", f)
      val i = Intent(Intent.ACTION_VIEW)
        .setDataAndType(uri, "application/vnd.android.package-archive")
        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
      val act = appContext.currentActivity
      if (act != null) act.startActivity(i) else ctx.startActivity(i)
      null
    }
  }
}
