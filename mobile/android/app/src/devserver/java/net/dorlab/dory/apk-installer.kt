package net.dorlab.dory

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.net.Uri
import android.os.Build
import android.provider.Settings
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.InputStream
import java.security.MessageDigest
import java.util.Locale

/** Pure JVM helpers for streaming APK downloads and verifying SHA-256 checksums. */
object ApkDownloadVerifier {
    fun sha256Hex(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        FileInputStream(file).use { input ->
            val buf = ByteArray(16 * 1024)
            var n: Int
            while (input.read(buf).also { n = it } > 0) {
                digest.update(buf, 0, n)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    fun copyAndHash(
        input: InputStream,
        target: File,
        expectedBytes: Long,
        onProgress: (percent: Int) -> Unit
    ): String {
        target.parentFile?.mkdirs()
        val digest = MessageDigest.getInstance("SHA-256")
        var total = 0L
        var lastPercent = -1
        FileOutputStream(target).use { out ->
            val buf = ByteArray(16 * 1024)
            var n: Int
            while (input.read(buf).also { n = it } > 0) {
                out.write(buf, 0, n)
                digest.update(buf, 0, n)
                total += n
                if (expectedBytes > 0) {
                    val pct = ((total * 100L) / expectedBytes).toInt().coerceIn(0, 100)
                    if (pct != lastPercent) {
                        lastPercent = pct
                        onProgress(pct)
                    }
                }
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    fun verify(actualSha256: String, expectedSha256: String): Boolean {
        val expected = expectedSha256.trim().lowercase(Locale.ROOT)
        if (expected.isEmpty()) return true
        return actualSha256.trim().lowercase(Locale.ROOT) == expected
    }
}

/** Handles PackageInstaller callbacks for Dory Prueba and Dory Dev updates. */
class ApkInstallReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
        val packageName = intent.getStringExtra(EXTRA_PACKAGE_NAME) ?: TRIAL_PACKAGE
        val worktreeId = intent.getStringExtra(EXTRA_WORKTREE_ID) ?: ""
        val threadId = intent.getStringExtra(EXTRA_THREAD_ID) ?: ""

        when (status) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                @Suppress("DEPRECATION")
                val confirm = intent.getParcelableExtra<Intent>(Intent.EXTRA_INTENT)
                if (confirm != null) {
                    confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    context.startActivity(confirm)
                }
            }

            PackageInstaller.STATUS_SUCCESS -> {
                DevPlugin.emitProgress(worktreeId, "open", 100, "Instalación completada.")
                if (packageName == TRIAL_PACKAGE && worktreeId.isNotEmpty() && threadId.isNotEmpty()) {
                    Thread {
                        try {
                            DevPlugin.pairAndLaunchTrial(context.applicationContext, threadId, worktreeId)
                        } catch (e: Exception) {
                            DevPlugin.emitProgress(
                                worktreeId,
                                "error",
                                0,
                                e.message?.takeIf { it.isNotBlank() } ?: "No se pudo abrir Dory Prueba."
                            )
                        }
                    }.start()
                }
            }

            PackageInstaller.STATUS_FAILURE_CONFLICT -> {
                val msg = if (packageName == TRIAL_PACKAGE) {
                    "La firma de Dory Prueba no coincide. Desinstala Dory Prueba una vez para continuar."
                } else {
                    "La firma de la actualización no coincide con la app instalada."
                }
                DevPlugin.emitProgress(worktreeId, "error", 0, msg)
                if (packageName == TRIAL_PACKAGE) {
                    val uninstall = Intent(Intent.ACTION_DELETE, Uri.parse("package:$TRIAL_PACKAGE"))
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    context.startActivity(uninstall)
                }
            }

            else -> {
                val extraMsg = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE)
                val msg = if (extraMsg.isNullOrBlank()) {
                    "No se pudo completar la instalación."
                } else {
                    "No se pudo instalar: $extraMsg"
                }
                DevPlugin.emitProgress(worktreeId, "error", 0, msg)
            }
        }
    }

    companion object {
        const val TRIAL_PACKAGE = "net.dorlab.dory.prueba"
        const val DEV_PACKAGE = "net.dorlab.dory.dev"
        const val EXTRA_PACKAGE_NAME = "dory_package_name"
        const val EXTRA_WORKTREE_ID = "dory_worktree_id"
        const val EXTRA_THREAD_ID = "dory_thread_id"

        fun canRequestInstalls(context: Context): Boolean {
            return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.packageManager.canRequestPackageInstalls()
            } else {
                true
            }
        }

        fun openInstallPermissionSettings(context: Context) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val intent = Intent(
                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:${context.packageName}")
                ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                context.startActivity(intent)
            }
        }

        fun openTrialSettings(context: Context) {
            val intent = Intent(
                Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                Uri.parse("package:$TRIAL_PACKAGE")
            ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(intent)
        }

        fun verifyApkPackageName(context: Context, apkFile: File, expectedPackage: String): Boolean {
            val info = context.packageManager.getPackageArchiveInfo(apkFile.absolutePath, 0)
                ?: return false
            return info.packageName == expectedPackage
        }

        fun readFingerprint(context: Context, packageName: String): String? {
            return try {
                val res = context.packageManager.getResourcesForApplication(packageName)
                val id = res.getIdentifier("dev_fingerprint", "string", packageName)
                if (id == 0) return null
                res.getString(id).takeIf { it.isNotBlank() }
            } catch (_: Exception) {
                null
            }
        }

        fun installApk(
            context: Context,
            apkFile: File,
            expectedPackage: String,
            worktreeId: String,
            threadId: String
        ) {
            val installer = context.packageManager.packageInstaller
            val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
            params.setAppPackageName(expectedPackage)
            val sessionId = installer.createSession(params)
            installer.openSession(sessionId).use { session ->
                FileInputStream(apkFile).use { input ->
                    session.openWrite("base.apk", 0, apkFile.length()).use { out ->
                        val buf = ByteArray(32 * 1024)
                        var n: Int
                        while (input.read(buf).also { n = it } > 0) {
                            out.write(buf, 0, n)
                        }
                        session.fsync(out)
                    }
                }
                val callbackIntent = Intent(context, ApkInstallReceiver::class.java)
                    .putExtra(EXTRA_PACKAGE_NAME, expectedPackage)
                    .putExtra(EXTRA_WORKTREE_ID, worktreeId)
                    .putExtra(EXTRA_THREAD_ID, threadId)
                val flags = PendingIntent.FLAG_UPDATE_CURRENT or
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0
                val pi = PendingIntent.getBroadcast(context, sessionId, callbackIntent, flags)
                session.commit(pi.intentSender)
            }
        }

        fun launchTrialHandoff(
            context: Context,
            address: String,
            code: String,
            hubPort: Int = 0,
            worktreeId: String = ""
        ) {
            val intent = Intent()
                .setComponent(ComponentName(TRIAL_PACKAGE, "net.dorlab.dory.TrialHandoffActivity"))
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                .putExtra("address", address)
                .putExtra("code", code)
                .putExtra("hub_port", hubPort)
                .putExtra("worktree_id", worktreeId)
            context.startActivity(intent)
        }
    }
}

/** Receives visibility pings from Dory Prueba so TunnelService keeps sending hub keepalives. */
class TrialVisibilityReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        TunnelService.markTrialVisible()
    }
}
