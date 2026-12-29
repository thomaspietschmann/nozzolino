package app.notes.mobile

import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.util.Log
import kotlin.concurrent.thread

/**
 * Runs a single native sync pass right after the app went to the background, so that the
 * last edits reach the server without waiting for [SyncWorker], and then stops itself. It
 * does not keep running: Android 15+ limits this service type to 6 hours per day, and Doze
 * cuts the network for foreground services, too.
 */
class SyncForegroundService : Service() {

    companion object {
        private const val TAG = "SyncFgService"
        private const val NOTIFICATION_ID = 0x5C

        /** Falls back to WorkManager if the system does not allow the service to start. */
        fun start(context: Context) {
            val intent = Intent(context, SyncForegroundService::class.java)
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    context.startForegroundService(intent)
                } else {
                    context.startService(intent)
                }
            } catch (e: IllegalStateException) {
                Log.w(TAG, "foreground service not allowed: ${e.message}")
                SyncWorker.runOnce(context)
            }
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        try {
            val notification = NativeSync.progressNotification(this)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(
                    NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC,
                )
            } else {
                startForeground(NOTIFICATION_ID, notification)
            }
        } catch (e: IllegalStateException) {
            // ForegroundServiceStartNotAllowedException, e.g. when the daily limit is used up.
            Log.w(TAG, "could not enter the foreground: ${e.message}")
            SyncWorker.runOnce(this)
            stopSelf(startId)
            return START_NOT_STICKY
        }
        thread(name = "notes-sync") {
            SyncWorker.followUp(applicationContext, null, NativeSync.run(applicationContext))
            stopSelf(startId)
        }
        return START_NOT_STICKY
    }

    /** Android 15+: the dataSync time limit is used up; not stopping now crashes the app. */
    override fun onTimeout(startId: Int, fgsType: Int) {
        NativeSync.cancel()
        stopSelf()
    }
}
