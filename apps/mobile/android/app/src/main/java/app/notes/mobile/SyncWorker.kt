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
import androidx.work.workDataOf
import java.util.concurrent.TimeUnit

/**
 * Background sync. WorkManager survives process death and reboots and has no
 * foreground-service time limit (Android 15+ stops dataSync services after 6 hours per
 * day). Passes follow each other after a few minutes, see [FollowUps]; the periodic work
 * restarts that chain should it ever break. Without a network a due pass waits and runs
 * once there is one. The system may delay all of this, in particular while the device is
 * in Doze or if the app is used rarely. An app cannot avoid that.
 */
class SyncWorker(context: Context, params: WorkerParameters) : Worker(context, params) {

    override fun doWork(): Result {
        val keepGoing = NativeSync.run(applicationContext)
        followUp(applicationContext, inputData.getString(KEY_NAME), keepGoing)
        return Result.success()
    }

    override fun onStopped() = NativeSync.cancel()

    companion object {
        private const val PERIODIC = "notes-sync"
        private const val ONCE = "notes-sync-once"
        private const val KEY_NAME = "name"

        /** WorkManager's minimum interval. */
        private const val INTERVAL_MINUTES = 15L

        private val ONLINE =
            Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()

        /** Schedules the periodic sync for a complete server config, cancels it otherwise. */
        fun update(context: Context, config: SyncConfig) {
            val manager = WorkManager.getInstance(context)
            if (!config.isRunnable) {
                manager.cancelUniqueWork(PERIODIC)
                FollowUps.NAMES.forEach(manager::cancelUniqueWork)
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

        /** To be called after each native pass, see [FollowUps.afterPass]. */
        fun followUp(context: Context, current: String?, keepGoing: Boolean) =
            FollowUps { name ->
                WorkManager.getInstance(context).enqueueUniqueWork(
                    name,
                    ExistingWorkPolicy.REPLACE,
                    OneTimeWorkRequest.Builder(SyncWorker::class.java)
                        .setInitialDelay(FollowUps.DELAY_MINUTES, TimeUnit.MINUTES)
                        .setInputData(workDataOf(KEY_NAME to name))
                        .setConstraints(ONLINE)
                        .build(),
                )
            }.afterPass(current, keepGoing)

        fun runOnce(context: Context) {
            WorkManager.getInstance(context).enqueueUniqueWork(
                ONCE,
                ExistingWorkPolicy.KEEP,
                OneTimeWorkRequest.Builder(SyncWorker::class.java).setConstraints(ONLINE).build(),
            )
        }
    }
}
