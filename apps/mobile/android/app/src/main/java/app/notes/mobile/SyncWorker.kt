package app.notes.mobile

import android.content.Context
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequest
import androidx.work.PeriodicWorkRequest
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import java.util.concurrent.TimeUnit

/**
 * Periodic background sync. WorkManager survives process death and reboots and has no
 * foreground-service time limit (Android 15+ stops dataSync services after 6 hours per
 * day). The system may delay runs, in particular while the device is in Doze.
 */
class SyncWorker(context: Context, params: WorkerParameters) : Worker(context, params) {

    override fun doWork(): Result {
        NativeSync.run(applicationContext)
        return Result.success()
    }

    override fun onStopped() = NativeSync.cancel()

    companion object {
        private const val PERIODIC = "notes-sync"
        private const val ONCE = "notes-sync-once"

        /** WorkManager's minimum interval. */
        private const val INTERVAL_MINUTES = 15L

        private val ONLINE =
            Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()

        /** Schedules the periodic sync for a complete server config, cancels it otherwise. */
        fun update(context: Context, config: SyncConfig) {
            val manager = WorkManager.getInstance(context)
            if (!config.isRunnable) {
                manager.cancelUniqueWork(PERIODIC)
                return
            }
            manager.enqueueUniquePeriodicWork(
                PERIODIC,
                ExistingPeriodicWorkPolicy.KEEP,
                PeriodicWorkRequest.Builder(
                    SyncWorker::class.java, INTERVAL_MINUTES, TimeUnit.MINUTES,
                ).setConstraints(ONLINE).build(),
            )
        }

        fun runOnce(context: Context) {
            WorkManager.getInstance(context).enqueueUniqueWork(
                ONCE,
                ExistingWorkPolicy.KEEP,
                OneTimeWorkRequest.Builder(SyncWorker::class.java).setConstraints(ONLINE).build(),
            )
        }
    }
}
