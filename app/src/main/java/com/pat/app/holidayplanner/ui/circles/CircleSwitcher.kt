package com.pat.app.holidayplanner.ui.circles

import android.widget.Toast
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.Groups
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.pat.app.holidayplanner.R
import com.pat.app.holidayplanner.data.prefs.SessionStore
import com.pat.app.holidayplanner.data.repo.CircleRepository
import org.koin.compose.koinInject

/** Opens the Circles screen; handed down by the navigation, a no-op in previews and tests. */
val LocalOpenCircles = staticCompositionLocalOf<() -> Unit> { {} }

/**
 * The title of a tab, with the circle being looked at named under it ("All circles" when it shows
 * them all). Tapping the name opens the Circles screen, where the circle is picked, invited to or
 * renamed. A build without sign-in has no circles and shows the title alone.
 */
@Composable
fun TabTitle(title: String, circles: CircleRepository = koinInject()) {
    val all by circles.circles.collectAsStateWithLifecycle(initialValue = emptyList())
    val shown by circles.shown.collectAsStateWithLifecycle(initialValue = "")
    if (all.isEmpty()) {
        Text(title)
        return
    }
    val openCircles = LocalOpenCircles.current
    val current = all.firstOrNull { it.id == shown } ?: all.singleOrNull()

    Column {
        Text(title, style = MaterialTheme.typography.titleMedium)
        Row(
            modifier = Modifier
                .clip(MaterialTheme.shapes.small)
                .clickable(onClickLabel = stringResource(R.string.circles_title), role = Role.Button) { openCircles() },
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
            Icon(
                Icons.AutoMirrored.Filled.KeyboardArrowRight,
                contentDescription = null,
                modifier = Modifier.size(18.dp),
                tint = MaterialTheme.colorScheme.primary,
            )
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
