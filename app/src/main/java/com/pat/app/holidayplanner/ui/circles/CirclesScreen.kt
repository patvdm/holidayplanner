package com.pat.app.holidayplanner.ui.circles

import android.content.Context
import android.content.Intent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.pat.app.holidayplanner.R
import com.pat.app.holidayplanner.data.repo.Invitation
import com.pat.app.holidayplanner.domain.Circle
import com.pat.app.holidayplanner.ui.components.BackTopBar
import com.pat.app.holidayplanner.ui.components.TextInputDialog
import org.koin.compose.viewmodel.koinViewModel

/** What the screen is asking about at the moment: at most one dialog at a time. */
private sealed interface Asking {
    data object NewCircle : Asking
    data object JoinCode : Asking
    data class Rename(val circle: Circle) : Asking
    data class Leave(val circle: Circle) : Asking
}

/**
 * The circles someone is in: who is in each, which one new things go into, and the ways to make,
 * share, rename and leave them.
 */
@Composable
fun CirclesScreen(onBack: () -> Unit, viewModel: CirclesViewModel = koinViewModel()) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val context = LocalContext.current
    var asking by remember { mutableStateOf<Asking?>(null) }

    // A new invitation goes straight to the share sheet, so it can be sent wherever the person likes.
    LaunchedEffect(state.invitation) {
        state.invitation?.let { invitation ->
            context.shareInvitation(invitation)
            viewModel.invitationHandled()
        }
    }

    Scaffold(
        topBar = { BackTopBar(stringResource(R.string.circles_title), onBack = onBack) },
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(stringResource(R.string.circles_intro), style = MaterialTheme.typography.bodyMedium)
            if (state.busy) LinearProgressIndicator(modifier = Modifier.fillMaxWidth())
            state.error?.let { reason ->
                Text(
                    text = stringResource(R.string.circles_failed, reason),
                    color = MaterialTheme.colorScheme.error,
                    style = MaterialTheme.typography.bodySmall,
                )
            }
            CircleChoices(
                state = state,
                viewModel = viewModel,
                onRename = { asking = Asking.Rename(it) },
                onLeave = { asking = Asking.Leave(it) },
            )
            Button(onClick = { asking = Asking.NewCircle }, modifier = Modifier.fillMaxWidth()) {
                Text(stringResource(R.string.circles_new))
            }
            OutlinedButton(onClick = { asking = Asking.JoinCode }, modifier = Modifier.fillMaxWidth()) {
                Text(stringResource(R.string.circles_join))
            }
        }
    }

    when (val current = asking) {
        null -> Unit
        Asking.NewCircle -> TextInputDialog(
            title = stringResource(R.string.circles_new),
            label = stringResource(R.string.circles_name_label),
            onConfirm = { name ->
                if (name.isNotBlank()) viewModel.create(name)
                asking = null
            },
            onDismiss = { asking = null },
        )
        Asking.JoinCode -> TextInputDialog(
            title = stringResource(R.string.circles_join),
            label = stringResource(R.string.circles_code_label),
            confirmLabel = stringResource(R.string.circles_join_confirm),
            onConfirm = { code ->
                if (code.isNotBlank()) viewModel.join(code)
                asking = null
            },
            onDismiss = { asking = null },
        )
        is Asking.Rename -> TextInputDialog(
            title = stringResource(R.string.circles_rename),
            label = stringResource(R.string.circles_name_label),
            initial = current.circle.name,
            onConfirm = { name ->
                if (name.isNotBlank()) viewModel.rename(current.circle.id, name)
                asking = null
            },
            onDismiss = { asking = null },
        )
        is Asking.Leave -> AlertDialog(
            onDismissRequest = { asking = null },
            title = { Text(stringResource(R.string.circles_leave_title, current.circle.name)) },
            text = { Text(stringResource(R.string.circles_leave_message)) },
            confirmButton = {
                TextButton(
                    onClick = {
                        viewModel.leave(current.circle.id)
                        asking = null
                    },
                ) { Text(stringResource(R.string.circles_leave)) }
            },
            dismissButton = {
                TextButton(onClick = { asking = null }) { Text(stringResource(R.string.action_cancel)) }
            },
        )
    }
}

/** "All circles" (for someone in more than one) and a card per circle; the radio is what the tabs show. */
@Composable
private fun CircleChoices(
    state: CirclesUiState,
    viewModel: CirclesViewModel,
    onRename: (Circle) -> Unit,
    onLeave: (Circle) -> Unit,
) {
    if (state.canShowAll) AllCirclesCard(selected = state.shownId.isBlank(), onSelect = viewModel::showAll)
    state.circles.forEach { circle ->
        CircleCard(
            circle = circle,
            shown = circle.id == state.shownId || state.circles.size == 1,
            active = circle.id == state.activeId,
            canLeave = state.canLeave,
            onUse = { viewModel.use(circle.id) },
            onInvite = { viewModel.invite(circle) },
            onRename = { onRename(circle) },
            onLeave = { onLeave(circle) },
        )
    }
}

/** Every circle's plans in the tabs at once; new things still go to the selected circle's. */
@Composable
private fun AllCirclesCard(selected: Boolean, onSelect: () -> Unit) {
    Card(modifier = Modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier.padding(start = 4.dp, end = 12.dp, top = 8.dp, bottom = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            RadioButton(selected = selected, onClick = onSelect)
            Column(modifier = Modifier.weight(1f)) {
                Text(stringResource(R.string.circles_all), style = MaterialTheme.typography.titleMedium)
                Text(
                    text = stringResource(R.string.circles_all_about),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}

@Composable
private fun CircleCard(
    circle: Circle,
    shown: Boolean,
    active: Boolean,
    canLeave: Boolean,
    onUse: () -> Unit,
    onInvite: () -> Unit,
    onRename: () -> Unit,
    onLeave: () -> Unit,
) {
    Card(modifier = Modifier.fillMaxWidth()) {
        Column(modifier = Modifier.padding(start = 4.dp, end = 12.dp, top = 8.dp, bottom = 4.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                RadioButton(selected = shown, onClick = onUse)
                Column(modifier = Modifier.weight(1f)) {
                    Text(circle.name, style = MaterialTheme.typography.titleMedium)
                    val names = circle.members.map { member ->
                        if (member.isMe) stringResource(R.string.circles_member_me, member.name) else member.name
                    }
                    Text(
                        text = names.joinToString(),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    if (active) {
                        Text(
                            text = stringResource(R.string.circles_active),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.primary,
                        )
                    }
                }
            }
            Row(modifier = Modifier.padding(start = 8.dp), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                TextButton(onClick = onInvite) { Text(stringResource(R.string.circles_invite)) }
                TextButton(onClick = onRename) { Text(stringResource(R.string.circles_rename)) }
                if (canLeave) TextButton(onClick = onLeave) { Text(stringResource(R.string.circles_leave)) }
            }
        }
    }
}

private fun Context.shareInvitation(invitation: Invitation) {
    val send = Intent(Intent.ACTION_SEND)
        .setType("text/plain")
        .putExtra(Intent.EXTRA_TEXT, getString(R.string.circles_invite_text, invitation.circleName, invitation.link))
    startActivity(Intent.createChooser(send, getString(R.string.circles_invite)))
}
