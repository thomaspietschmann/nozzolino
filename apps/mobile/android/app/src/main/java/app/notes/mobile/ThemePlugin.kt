package app.notes.mobile

import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin

/** Lets the page choose the colour behind the system bars, see systemBars.ts. */
@CapacitorPlugin(name = "ThemePlugin")
class ThemePlugin : Plugin() {

    /**
     * Changes the theme of the activity rather than the window: the SystemBars plugin paints
     * the background of the theme again whenever the configuration changes.
     */
    @PluginMethod
    fun setTheme(call: PluginCall) {
        val dark = call.getBoolean("dark", true) ?: true
        bridge.executeOnMainThread {
            activity.setTheme(if (dark) R.style.AppTheme_NoActionBar else R.style.AppTheme_NoActionBar_Light)
            call.resolve()
        }
    }
}
