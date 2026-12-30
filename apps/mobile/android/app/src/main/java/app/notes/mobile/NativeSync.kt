package app.notes.mobile

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import android.util.Log
import androidx.core.app.NotificationCompat
import okhttp3.OkHttpClient
import java.util.concurrent.TimeUnit

/** Sync settings forwarded by the JS bridge through [SyncPlugin.setConfig]. */
data class SyncConfig(val mode: String, val url: String, val token: String, val vaultUri: String) {
    val isRunnable: Boolean
        get() = mode == "server" && serverUrlAllowed(url) && token.isNotEmpty() && vaultUri.isNotEmpty()

    fun save(context: Context) {
        prefs(context).edit()
            .putString("mode", mode)
            .putString("server_url", url)
            .putString("token", token)
            .putString("vault_uri", vaultUri)
            .apply()
    }

    companion object {
        private fun prefs(context: Context) = context.getSharedPreferences("sync_config", 0)

        fun load(context: Context): SyncConfig {
            val prefs = prefs(context)
            return SyncConfig(
                mode = prefs.getString("mode", null) ?: "none",
                url = prefs.getString("server_url", null) ?: "",
                token = prefs.getString("token", null) ?: "",
                vaultUri = prefs.getString("vault_uri", null) ?: "",
            )
        }
    }
}

/**
 * Runs native sync passes for [SyncForegroundService] and [SyncWorker]. At most one pass
 * runs at a time, and none while the JS engine owns the vault (see [SyncOwnership]).
 */
object NativeSync {
    private const val TAG = "NativeSync"
    private const val CHANNEL_PROGRESS = "notes_sync"
    private const val CHANNEL_ALERTS = "notes_sync_alerts"
    private const val HELD_NOTIFICATION_ID = 0x5D

    val ownership = SyncOwnership(SystemClock::elapsedRealtime)
    private val slot = PassSlot()

    private val http: OkHttpClient by lazy {
        OkHttpClient.Builder()
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(30, TimeUnit.SECONDS)
            .writeTimeout(30, TimeUnit.SECONDS)
            .build()
    }

    /**
     * Runs one pass on the calling thread. Never throws; the next run retries. Returns
     * whether native still owns the vault, i.e. whether another pass should follow.
     */
    fun run(context: Context): Boolean {
        val pass = slot.tryEnter() ?: return false
        try {
            runPass(context, pass)
        } finally {
            slot.leave(pass)
        }
        return SyncConfig.load(context).isRunnable && ownership.nativeMayRun()
    }

    private fun runPass(context: Context, pass: PassSlot.Pass) {
        try {
            val mayContinue = { !pass.cancelled && ownership.nativeMayRun() }
            val config = SyncConfig.load(context)
            if (!config.isRunnable || !mayContinue()) return
            val vault = Uri.parse(config.vaultUri)
            val held = context.contentResolver.persistedUriPermissions.any {
                it.uri == vault && it.isReadPermission && it.isWritePermission
            }
            if (!held) {
                Log.w(TAG, "no access to the vault folder; skipping pass")
                return
            }

            val store = EtagStore(context)
            val scope = etagScope(config.vaultUri, config.url)
            val known = store.load(scope)
            val result = try {
                SyncPass(
                    VaultFiles(SafDocTree(context.contentResolver, vault)),
                    HttpServerApi(http, config.url, config.token),
                    known,
                    mayContinue,
                    { Log.d(TAG, it) },
                ).run()
            } finally {
                store.save(scope, known)
            }
            when (result) {
                is PassResult.Held -> notifyHeld(context, result.deletes)
                is PassResult.Done -> manager(context).cancel(HELD_NOTIFICATION_ID)
                PassResult.Cancelled -> Unit
            }
            Log.d(TAG, "pass finished: $result")
        } catch (e: Exception) {
            Log.w(TAG, "sync pass failed: ${e.message}")
        }
    }

    /** Asks a running pass to stop and aborts its network calls. Does not block. */
    fun cancel() {
        slot.cancel()
        http.dispatcher.cancelAll()
    }

    fun awaitIdle(timeoutMs: Long): Boolean = slot.awaitIdle(timeoutMs)

    // ── Notifications ────────────────────────────────────────────────────────

    private fun manager(context: Context) =
        context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

    private fun builder(context: Context, channel: String): NotificationCompat.Builder {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val (name, importance) = if (channel == CHANNEL_ALERTS) {
                "Sync problems" to NotificationManager.IMPORTANCE_DEFAULT
            } else {
                "Background sync" to NotificationManager.IMPORTANCE_MIN
            }
            manager(context).createNotificationChannel(NotificationChannel(channel, name, importance))
        }
        val open = Intent(context, MainActivity::class.java)
            .setAction(Intent.ACTION_MAIN)
            .addCategory(Intent.CATEGORY_LAUNCHER)
        return NotificationCompat.Builder(context, channel)
            .setSmallIcon(android.R.drawable.stat_notify_sync)
            .setContentIntent(
                PendingIntent.getActivity(context, 0, open, PendingIntent.FLAG_IMMUTABLE),
            )
    }

    fun progressNotification(context: Context): Notification =
        builder(context, CHANNEL_PROGRESS)
            .setContentTitle("Nozzolino")
            .setContentText("Syncing in the background")
            .setPriority(NotificationCompat.PRIORITY_MIN)
            .setOngoing(true)
            .setSilent(true)
            .build()

    private fun notifyHeld(context: Context, deletes: Int) {
        val text = "$deletes deletions were held back because most of the vault seems to be " +
            "missing on one side. Nothing was deleted. Open Nozzolino to check."
        manager(context).notify(
            HELD_NOTIFICATION_ID,
            builder(context, CHANNEL_ALERTS)
                .setContentTitle("Sync paused")
                .setContentText(text)
                .setStyle(NotificationCompat.BigTextStyle().bigText(text))
                .setOnlyAlertOnce(true)
                .setAutoCancel(true)
                .build(),
        )
    }
}
