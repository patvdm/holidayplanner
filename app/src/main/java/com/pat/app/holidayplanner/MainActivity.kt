package com.pat.app.holidayplanner

import android.content.Intent
import android.graphics.Color
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import com.pat.app.holidayplanner.ui.AppRoot
import androidx.compose.runtime.LaunchedEffect
import androidx.lifecycle.lifecycleScope
import com.pat.app.holidayplanner.data.prefs.SessionStore
import kotlinx.coroutines.launch
import org.koin.android.ext.android.inject
import com.pat.app.holidayplanner.ui.theme.HolidayPlannerTheme
import com.pat.app.holidayplanner.ui.theme.rememberDarkTheme

private const val JOIN = "join"

class MainActivity : ComponentActivity() {

    private val session: SessionStore by inject()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (savedInstanceState == null) rememberInvitation(intent)
        // Dark bars from the first frame, since dark is the default; corrected below once the saved
        // choice is read, so the bar icons follow the app rather than the phone's own setting.
        enableEdgeToEdge(systemBarsFor(dark = true), systemBarsFor(dark = true))
        // Every menu is a separate window, and closing one hands focus back here. Left to decide for
        // itself the system would sometimes raise the keyboard on that hand-back, with no text field
        // anywhere near. Set in code rather than the manifest, where it was not reaching the window.
        window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_HIDDEN)
        setContent {
            val dark = rememberDarkTheme()
            LaunchedEffect(dark) { enableEdgeToEdge(systemBarsFor(dark), systemBarsFor(dark)) }
            HolidayPlannerTheme(darkTheme = dark) {
                AppRoot()
            }
        }
    }

    /** Transparent either way; the style decides whether the bar's icons are light or dark. */
    private fun systemBarsFor(dark: Boolean): SystemBarStyle =
        if (dark) SystemBarStyle.dark(Color.TRANSPARENT) else SystemBarStyle.light(Color.TRANSPARENT, Color.TRANSPARENT)

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        rememberInvitation(intent)
    }

    /**
     * An invitation link, https://<backend>/join/<code> or holidayplanner://join/<code>, leaves its
     * code in the session; the app joins once somebody is signed in (see PendingJoin).
     */
    private fun rememberInvitation(intent: Intent?) {
        val link = intent?.data ?: return
        val invited = link.host == JOIN || link.pathSegments.firstOrNull() == JOIN
        val code = link.lastPathSegment?.takeIf { invited && it != JOIN }?.trim().orEmpty()
        if (code.isNotEmpty()) lifecycleScope.launch { session.setPendingJoin(code) }
    }

    override fun onResume() {
        super.onResume()
        // Re-asserted here because setting it in onCreate alone does not survive the content view.
        window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_HIDDEN)
    }
}
