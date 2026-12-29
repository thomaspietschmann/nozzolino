package app.notes.mobile

import java.util.concurrent.TimeUnit
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.withLock

/**
 * Decides which engine may touch the vault: the JS engine while the app is visible, the
 * native pass otherwise. After the app is hidden the JS engine first finishes its running
 * pass and then calls [release]; if it never does (WebView suspended or crashed), the
 * native side takes over after [GRACE_MS].
 */
class SyncOwnership(private val now: () -> Long) {
    companion object {
        const val GRACE_MS = 2L * 60L * 1000L
    }

    // A process started by WorkManager has no activity, so native owns the vault.
    private var visible = false
    private var released = true
    private var hiddenAt = 0L

    @Synchronized
    fun onVisible() {
        visible = true
        released = false
    }

    @Synchronized
    fun onHidden() {
        visible = false
        hiddenAt = now()
    }

    /** Returns false if the app is visible again and native must not start. */
    @Synchronized
    fun release(): Boolean {
        if (!visible) released = true
        return !visible
    }

    @Synchronized
    fun nativeMayRun(): Boolean = !visible && (released || now() - hiddenAt >= GRACE_MS)
}

/** Allows one native pass at a time and lets others cancel it and wait for its end. */
class PassSlot {
    class Pass {
        @Volatile
        var cancelled = false
            internal set
    }

    private val lock = ReentrantLock()
    private val idle = lock.newCondition()
    private var current: Pass? = null

    /** Null if another pass is running. */
    fun tryEnter(): Pass? = lock.withLock {
        if (current != null) null else Pass().also { current = it }
    }

    fun leave(pass: Pass) = lock.withLock {
        if (current === pass) {
            current = null
            idle.signalAll()
        }
    }

    fun cancel() = lock.withLock { current?.cancelled = true }

    /** Returns false if a pass is still running after [timeoutMs]. */
    fun awaitIdle(timeoutMs: Long): Boolean = lock.withLock {
        var left = TimeUnit.MILLISECONDS.toNanos(timeoutMs)
        while (current != null) {
            if (left <= 0) return false
            left = idle.awaitNanos(left)
        }
        true
    }
}
