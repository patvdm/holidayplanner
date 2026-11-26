package com.pat.app.holidayplanner.data.update

import android.content.Context
import android.util.Log
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.IntentSenderRequest
import com.google.android.play.core.appupdate.AppUpdateInfo
import com.google.android.play.core.appupdate.AppUpdateManagerFactory
import com.google.android.play.core.appupdate.AppUpdateOptions
import com.google.android.play.core.install.InstallStateUpdatedListener
import com.google.android.play.core.install.model.AppUpdateType
import com.google.android.play.core.install.model.InstallStatus
import com.google.android.play.core.install.model.UpdateAvailability
import com.pat.app.holidayplanner.BuildConfig
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.tasks.await

private const val TAG = "PlayUpdates"

/** Play's update priority (0-5, set when a release is sent) from which the app waits for nobody. */
private const val URGENT_PRIORITY = 4

/** What one check found. */
enum class UpdateCheck {
    UP_TO_DATE,
    READY,
    FAILED,

    /** A build from Android Studio, which Play knows nothing about. */
    NOT_SET_UP,
}

/** Where a Play update stands, as far as the app shows it. */
enum class PlayUpdateState {
    NONE,

    /** Play has a newer version and has not been asked for it yet (or was told "not now"). */
    AVAILABLE,
    DOWNLOADING,

    /** Downloaded in the background; one restart installs it. */
    DOWNLOADED,
}

/**
 * Updates for copies installed from Google Play, through Play's own in-app update screens: Play asks
 * "Update?", downloads in the background while the app is used, and the app then offers a restart.
 * A release sent with priority [URGENT_PRIORITY] or more takes over the screen until it is installed.
 * Builds from Android Studio have no updates: Play only updates copies it installed.
 */
class PlayUpdates(context: Context) {

    val enabled: Boolean = !BuildConfig.DEBUG

    private val manager by lazy { AppUpdateManagerFactory.create(context) }
    private val state = MutableStateFlow(PlayUpdateState.NONE)
    private var info: AppUpdateInfo? = null
    private var listening = false

    val status: StateFlow<PlayUpdateState> = state.asStateFlow()

    /** "Not now" was said to Play's offer; it is not repeated until the app starts again. */
    var declined = false

    private val listener = InstallStateUpdatedListener { install ->
        state.value = when (install.installStatus()) {
            InstallStatus.DOWNLOADED -> PlayUpdateState.DOWNLOADED
            InstallStatus.PENDING, InstallStatus.DOWNLOADING, InstallStatus.INSTALLING -> PlayUpdateState.DOWNLOADING
            InstallStatus.CANCELED, InstallStatus.FAILED -> PlayUpdateState.AVAILABLE
            else -> state.value
        }
    }

    /** Asks Play what it has. Play builds only; anything else is [UpdateCheck.NOT_SET_UP]. */
    suspend fun check(): UpdateCheck {
        if (!enabled) return UpdateCheck.NOT_SET_UP
        if (!listening) {
            manager.registerListener(listener)
            listening = true
        }
        val found = runCatching { manager.appUpdateInfo.await() }.getOrElse {
            Log.w(TAG, "could not ask Google Play: ${it.message}")
            return UpdateCheck.FAILED
        }
        info = found
        state.value = when {
            found.installStatus() == InstallStatus.DOWNLOADED -> PlayUpdateState.DOWNLOADED
            found.updateAvailability() == UpdateAvailability.DEVELOPER_TRIGGERED_UPDATE_IN_PROGRESS ->
                PlayUpdateState.DOWNLOADING
            found.updateAvailability() == UpdateAvailability.UPDATE_AVAILABLE -> PlayUpdateState.AVAILABLE
            else -> PlayUpdateState.NONE
        }
        return when (state.value) {
            PlayUpdateState.NONE -> UpdateCheck.UP_TO_DATE
            else -> UpdateCheck.READY
        }
    }

    /**
     * Hands over to Play's update screen: the full-screen one for an urgent release or one already
     * under way that way, otherwise the small one that downloads in the background.
     */
    fun start(launcher: ActivityResultLauncher<IntentSenderRequest>) {
        val found = info ?: return
        val urgent = found.updatePriority() >= URGENT_PRIORITY ||
            found.updateAvailability() == UpdateAvailability.DEVELOPER_TRIGGERED_UPDATE_IN_PROGRESS
        val type = when {
            urgent && found.isUpdateTypeAllowed(AppUpdateType.IMMEDIATE) -> AppUpdateType.IMMEDIATE
            found.isUpdateTypeAllowed(AppUpdateType.FLEXIBLE) -> AppUpdateType.FLEXIBLE
            found.isUpdateTypeAllowed(AppUpdateType.IMMEDIATE) -> AppUpdateType.IMMEDIATE
            else -> return
        }
        runCatching { manager.startUpdateFlowForResult(found, launcher, AppUpdateOptions.newBuilder(type).build()) }
            .onFailure { Log.w(TAG, "could not start the update: ${it.message}") }
        // The info is spent once used; the next check fetches a fresh one.
        info = null
    }

    /** Installs the downloaded update; the app closes and Play opens it again. */
    fun restart() {
        manager.completeUpdate()
    }
}
