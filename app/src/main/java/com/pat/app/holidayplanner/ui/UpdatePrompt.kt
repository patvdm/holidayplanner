package com.pat.app.holidayplanner.ui

import android.app.Activity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import com.pat.app.holidayplanner.data.sync.SyncRepository
import com.pat.app.holidayplanner.data.update.PlayUpdateState
import com.pat.app.holidayplanner.data.update.PlayUpdates
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.pat.app.holidayplanner.R
import com.pat.app.holidayplanner.data.update.AppUpdater
import kotlinx.coroutines.launch
import org.koin.compose.koinInject

/**
 * Offers a downloaded update, once per version per app start. Later is fine: the background check
 * installs it by itself when the app is closed, once Android allows that.
 */
@Composable
fun UpdatePrompt(
    updater: AppUpdater = koinInject(),
    play: PlayUpdates = koinInject(),
    sync: SyncRepository = koinInject(),
) {
    if (play.enabled) PlayUpdatePrompt(play, sync) else ChannelUpdatePrompt(updater, sync)
}

@Composable
private fun ChannelUpdatePrompt(updater: AppUpdater, sync: SyncRepository) {
    val update by updater.state.collectAsStateWithLifecycle()
    var dismissedCode by rememberSaveable { mutableLongStateOf(0L) }
    // Changes that could not be sent when Install was tapped; null until then.
    var unsent by rememberSaveable { mutableStateOf<Int?>(null) }
    val scope = rememberCoroutineScope()
    val ready = update ?: return

    unsent?.let { count ->
        UnsentChangesDialog(
            count = count,
            onInstall = {
                unsent = null
                scope.launch { updater.install(interactive = true) }
            },
            onLater = { unsent = null },
        )
        return
    }
    if (ready.versionCode == dismissedCode) return

    AlertDialog(
        onDismissRequest = { dismissedCode = ready.versionCode },
        title = { Text(stringResource(R.string.update_title)) },
        text = { Text(stringResource(R.string.update_message, ready.versionName)) },
        confirmButton = {
            TextButton(
                onClick = {
                    dismissedCode = ready.versionCode
                    scope.launch {
                        // Sends whatever is waiting first; an update can rebuild the database.
                        val left = sync.sendPending()
                        if (left == 0) updater.install(interactive = true) else unsent = left
                    }
                },
            ) { Text(stringResource(R.string.update_install)) }
        },
        dismissButton = {
            TextButton(onClick = { dismissedCode = ready.versionCode }) { Text(stringResource(R.string.update_later)) }
        },
    )
}

/**
 * A copy from Google Play: each time the app comes to the front it asks Play for a newer version
 * and lets Play offer it, unless that offer was turned down since the app started. Once Play has
 * downloaded it, a restart is offered here; Later leaves it until the app next comes to the front.
 */
@Composable
private fun PlayUpdatePrompt(play: PlayUpdates, sync: SyncRepository) {
    val status by play.status.collectAsStateWithLifecycle()
    var restartLater by rememberSaveable { mutableStateOf(false) }
    var unsent by rememberSaveable { mutableStateOf<Int?>(null) }
    val scope = rememberCoroutineScope()
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.StartIntentSenderForResult()) { result ->
        if (result.resultCode != Activity.RESULT_OK) play.declined = true
    }

    LifecycleResumeEffect(Unit) {
        restartLater = false
        val job = scope.launch {
            play.check()
            val offer = play.status.value == PlayUpdateState.AVAILABLE && !play.declined
            if (offer) play.start(launcher)
        }
        onPauseOrDispose { job.cancel() }
    }

    unsent?.let { count ->
        UnsentChangesDialog(
            count = count,
            onInstall = {
                unsent = null
                play.restart()
            },
            onLater = { unsent = null },
        )
        return
    }
    if (status != PlayUpdateState.DOWNLOADED || restartLater) return

    AlertDialog(
        onDismissRequest = { restartLater = true },
        title = { Text(stringResource(R.string.update_title)) },
        text = { Text(stringResource(R.string.update_play_message)) },
        confirmButton = {
            TextButton(
                onClick = {
                    restartLater = true
                    scope.launch {
                        val left = sync.sendPending()
                        if (left == 0) play.restart() else unsent = left
                    }
                },
            ) { Text(stringResource(R.string.update_restart)) }
        },
        dismissButton = {
            TextButton(onClick = { restartLater = true }) { Text(stringResource(R.string.update_later)) }
        },
    )
}

/**
 * Install was tapped while some changes could not reach the sheet, most likely for want of a
 * connection. Installing anyway risks them, so it is asked rather than assumed.
 */
@Composable
private fun UnsentChangesDialog(count: Int, onInstall: () -> Unit, onLater: () -> Unit) {
    AlertDialog(
        onDismissRequest = onLater,
        title = { Text(stringResource(R.string.update_unsent_title)) },
        text = { Text(pluralStringResource(R.plurals.update_unsent_message, count, count)) },
        confirmButton = { TextButton(onClick = onInstall) { Text(stringResource(R.string.update_install_anyway)) } },
        dismissButton = { TextButton(onClick = onLater) { Text(stringResource(R.string.update_later)) } },
    )
}
