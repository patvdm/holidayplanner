package com.pat.app.holidayplanner.ui.circles

import android.widget.Toast
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ArrowDropDown
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Groups
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.PopupProperties
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.pat.app.holidayplanner.R
import com.pat.app.holidayplanner.data.prefs.SessionStore
import com.pat.app.holidayplanner.data.repo.CircleRepository
import kotlinx.coroutines.launch
import org.koin.compose.koinInject

/**
 * The title of a tab, with the circle being looked at named under it. Tapping the name switches to
 * another circle, or to all of them together; picking a circle also makes it where new things go.
 * Someone in a single circle sees its name and has nothing to switch; a build without sign-in has
 * no circles and shows the title alone.
 */
@Composable
fun TabTitle(title: String, circles: CircleRepository = koinInject()) {
    val all by circles.circles.collectAsStateWithLifecycle(initialValue = emptyList())
    val shown by circles.shown.collectAsStateWithLifecycle(initialValue = "")
    if (all.isEmpty()) {
        Text(title)
        return
    }
    val scope = rememberCoroutineScope()
    var open by remember { mutableStateOf(false) }
    val canSwitch = all.size > 1
    val current = all.firstOrNull { it.id == shown } ?: all.singleOrNull()

    Column {
        Text(title, style = MaterialTheme.typography.titleMedium)
        Row(
            modifier = Modifier
                .clip(MaterialTheme.shapes.small)
                .clickable(
                    enabled = canSwitch,
                    onClickLabel = stringResource(R.string.circles_switch),
                    role = Role.DropdownList,
                ) { open = true },
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(
                Icons.Filled.Groups,
                contentDescription = null,
                modifier = Modifier.size(16.dp),
                tint = MaterialTheme.colorScheme.primary,
            )
            Text(
                text = current?.name ?: stringResource(R.string.circles_all),
                modifier = Modifier.padding(start = 6.dp),
                style = MaterialTheme.typography.labelLarge,
                color = MaterialTheme.colorScheme.primary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (canSwitch) {
                Icon(Icons.Filled.ArrowDropDown, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
            }
        }
        // Not focusable: a focusable menu handing focus back is what used to flash the keyboard.
        DropdownMenu(
            expanded = open,
            onDismissRequest = { open = false },
            properties = PopupProperties(focusable = false),
        ) {
            DropdownMenuItem(
                text = { Text(stringResource(R.string.circles_all)) },
                leadingIcon = { if (shown.isEmpty()) Icon(Icons.Filled.Check, contentDescription = null) },
                onClick = {
                    open = false
                    scope.launch { circles.showAll() }
                },
            )
            all.forEach { circle ->
                DropdownMenuItem(
                    text = { Text(circle.name) },
                    leadingIcon = { if (shown == circle.id) Icon(Icons.Filled.Check, contentDescription = null) },
                    onClick = {
                        open = false
                        scope.launch { circles.show(circle.id) }
                    },
                )
            }
        }
    }
}

/**
 * Acts on an invitation link that opened the app: joins the circle and says so. The code waits in
 * the session until somebody is signed in, so a link tapped before the first sign-in still works.
 */
@Composable
fun PendingJoin(session: SessionStore = koinInject(), circles: CircleRepository = koinInject()) {
    val code by session.pendingJoin.collectAsStateWithLifecycle(initialValue = "")
    val context = LocalContext.current
    LaunchedEffect(code) {
        if (code.isBlank()) return@LaunchedEffect
        // Forgotten first, so a code that fails is not tried again on every start.
        session.setPendingJoin("")
        val message = circles.join(code).fold(
            onSuccess = { name -> context.getString(R.string.circles_joined, name) },
            onFailure = { context.getString(R.string.circles_join_failed, it.message.orEmpty()) },
        )
        Toast.makeText(context, message, Toast.LENGTH_LONG).show()
    }
}
