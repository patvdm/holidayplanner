package com.pat.app.holidayplanner.ui.components

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Person
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.pat.app.holidayplanner.R
import com.pat.app.holidayplanner.data.local.SyncMeta
import com.pat.app.holidayplanner.data.repo.Authors
import org.koin.compose.koinInject

/**
 * Who added a row, as a small person and a first name ("You" for your own), worn beside a spot's
 * other badges. Nothing in a circle of one, where it could only be you. With [long], it reads
 * "Added by Cristen" for a screen with room for it.
 */
@Composable
fun AddedBy(meta: SyncMeta?, modifier: Modifier = Modifier, long: Boolean = false) {
    val authors: Authors = koinInject()
    val names by authors.names.collectAsStateWithLifecycle()
    val author = meta?.let(names::of) ?: return
    val name = if (author.isMe) stringResource(R.string.added_by_you) else author.name
    Row(
        modifier = modifier,
        horizontalArrangement = Arrangement.spacedBy(3.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(
            imageVector = Icons.Outlined.Person,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.size(14.dp),
        )
        Text(
            text = if (long) stringResource(R.string.added_by, name) else name,
            style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}
