package app.notes.mobile

import android.graphics.Color
import android.graphics.Rect
import android.os.Bundle
import androidx.activity.BackEventCompat
import androidx.activity.OnBackPressedCallback
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import com.getcapacitor.BridgeActivity

class MainActivity : BridgeActivity() {
    companion object {
        /** Handled in edgeSwipe.ts. */
        const val EDGE_SWIPE_EVENT = "notes:edgeSwipe"
        private const val EDGE_DP = 32
        /** Android ignores exclusions beyond this height. */
        private const val EXCLUDED_HEIGHT_DP = 200
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        registerPlugin(VaultPlugin::class.java)
        registerPlugin(SyncPlugin::class.java)
        registerPlugin(ThemePlugin::class.java)
        super.onCreate(savedInstanceState)
        // The SystemBars plugin keeps the page clear of the bars. For the light theme see ThemePlugin.
        val bars = SystemBarStyle.dark(Color.TRANSPARENT)
        enableEdgeToEdge(bars, bars)
        keepLeftEdgeSwipe()
    }

    /**
     * With gesture navigation, Android turns a swipe from the left edge into "back", so the
     * WebView never sees the gesture that opens the sidebar. The system leaves a limited
     * area to the app (Android 10+). Elsewhere the back gesture tells from which edge it
     * came (Android 14+), and the page decides which of the two it is. The right edge and the
     * back button keep their meaning.
     */
    private fun keepLeftEdgeSwipe() {
        val webView = bridge.webView
        webView.addOnLayoutChangeListener { view, _, _, _, _, _, _, _, _ ->
            val density = resources.displayMetrics.density
            val half = (EXCLUDED_HEIGHT_DP * density / 2).toInt()
            val middle = view.height / 2
            val area = Rect(0, middle - half, (EDGE_DP * density).toInt(), middle + half)
            ViewCompat.setSystemGestureExclusionRects(view, listOf(area))
        }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            private var fromLeftEdge = false

            override fun handleOnBackStarted(backEvent: BackEventCompat) {
                fromLeftEdge = backEvent.swipeEdge == BackEventCompat.EDGE_LEFT
            }

            override fun handleOnBackCancelled() {
                fromLeftEdge = false
            }

            override fun handleOnBackPressed() {
                if (fromLeftEdge) {
                    fromLeftEdge = false
                    bridge.triggerWindowJSEvent(EDGE_SWIPE_EVENT)
                    return
                }
                isEnabled = false
                onBackPressedDispatcher.onBackPressed()
                isEnabled = true
            }
        })
    }
}
