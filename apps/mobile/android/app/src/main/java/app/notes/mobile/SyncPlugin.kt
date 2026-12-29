package app.notes.mobile

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.content.ContextCompat
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import kotlin.concurrent.thread

/**
 * Lets the JS bridge configure native background sync and hand the vault over.
 *
 * The JS SyncEngine owns the vault while the app is visible. When the app is hidden, the
 * bridge waits for the running JS pass and calls [start]; when it returns, the bridge
 * calls [stop] and waits for it before syncing again. Between the two, a single pass in
 * [SyncForegroundService] and the recurring [SyncWorker] keep the vault up to date. Both
 * engines share the etags in [EtagStore].
 */
@CapacitorPlugin(
    name = "SyncPlugin",
    permissions = [
        Permission(
            alias = "notifications",
            strings = [Manifest.permission.POST_NOTIFICATIONS],
        ),
    ],
)
class SyncPlugin : Plugin() {
    private companion object {
        const val STOP_TIMEOUT_MS = 10_000L
    }

    override fun handleOnStart() {
        super.handleOnStart()
        NativeSync.ownership.onVisible()
        NativeSync.cancel()
    }

    override fun handleOnStop() {
        super.handleOnStop()
        NativeSync.ownership.onHidden()
    }

    /** Persists the sync config and schedules or cancels the periodic background sync. */
    @PluginMethod
    fun setConfig(call: PluginCall) {
        val config = SyncConfig(
            mode = call.getString("mode") ?: "none",
            url = call.getString("url") ?: "",
            token = call.getString("token") ?: "",
            vaultUri = call.getString("vaultUri") ?: "",
        )
        config.save(context)
        SyncWorker.update(context, config)
        call.resolve()
    }

    /** Hands the vault to native and syncs once. Ignored if the app is visible again. */
    @PluginMethod
    fun start(call: PluginCall) {
        if (NativeSync.ownership.release()) SyncForegroundService.start(context)
        call.resolve()
    }

    /** Stops native sync; resolves once a running pass has ended (or after a timeout). */
    @PluginMethod
    fun stop(call: PluginCall) {
        NativeSync.cancel()
        // Wait on a separate thread: Capacitor runs all plugin calls on a single one.
        thread(name = "notes-sync-stop") {
            call.resolve(JSObject().put("idle", NativeSync.awaitIdle(STOP_TIMEOUT_MS)))
        }
    }

    /** Last synced etag per path for one vault + server. */
    @PluginMethod
    fun getEtags(call: PluginCall) {
        val scope = scopeOf(call) ?: return
        try {
            val etags = JSObject()
            for ((path, etag) in EtagStore(context).load(scope)) etags.put(path, etag)
            call.resolve(JSObject().put("etags", etags))
        } catch (e: Exception) {
            call.reject("getEtags failed: ${e.message}")
        }
    }

    @PluginMethod
    fun setEtags(call: PluginCall) {
        val scope = scopeOf(call) ?: return
        val etags = call.getObject("etags") ?: run { call.reject("etags required"); return }
        try {
            EtagStore(context).save(scope, decodeEtags(etags.toString()))
            call.resolve()
        } catch (e: Exception) {
            call.reject("setEtags failed: ${e.message}")
        }
    }

    private fun scopeOf(call: PluginCall): String? {
        val vaultUri = call.getString("vaultUri")
        val serverUrl = call.getString("serverUrl")
        if (vaultUri == null || serverUrl == null) {
            call.reject("vaultUri and serverUrl required")
            return null
        }
        return etagScope(vaultUri, serverUrl)
    }

    /**
     * Request the runtime POST_NOTIFICATIONS permission (required API 33+) so the
     * sync notifications are not suppressed. The JS bridge calls this once, in the
     * foreground, when server sync is set up; sync itself works without it. Resolves with
     * `{ granted: Boolean }`; below API 33 the permission is implicit (granted).
     */
    @PluginMethod
    fun requestNotificationPermission(call: PluginCall) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            call.resolve(JSObject().put("granted", true))
            return
        }
        if (ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS)
            == PackageManager.PERMISSION_GRANTED
        ) {
            call.resolve(JSObject().put("granted", true))
            return
        }
        requestPermissionForAlias("notifications", call, "notificationPermsCallback")
    }

    @PermissionCallback
    private fun notificationPermsCallback(call: PluginCall) {
        val granted = getPermissionState("notifications").toString() == "granted"
        call.resolve(JSObject().put("granted", granted))
    }
}
