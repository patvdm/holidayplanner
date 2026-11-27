package com.pat.app.holidayplanner.ui.components

import android.util.Patterns
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Card
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withLink
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.DialogProperties
import com.pat.app.holidayplanner.R

/** A note as a list row shows it: all of it, trimmed, or null when there is nothing written. */
fun String.noteOrNull(): String? = trim().takeIf(String::isNotEmpty)

private const val COLLAPSED_LINES = 4

/**
 * Notes shown where they are needed, not only where they are edited: the first few lines at a
 * glance, the rest a tap away, and any link in them opens in the browser. The pencil edits them
 * in place. With nothing written yet it is one quiet row offering to add some.
 */
@Composable
fun NotesCard(notes: String, onSave: (String) -> Unit, modifier: Modifier = Modifier) {
    var editing by remember { mutableStateOf(false) }
    var expanded by rememberSaveable { mutableStateOf(false) }
    var overflows by remember(notes) { mutableStateOf(false) }
    val written = notes.noteOrNull()
    val linkColor = MaterialTheme.colorScheme.primary
    val text = remember(written, linkColor) { written?.let { linkified(it, SpanStyle(color = linkColor)) } }

    Card(modifier = modifier.fillMaxWidth()) {
        Row(verticalAlignment = Alignment.Top) {
            Column(
                modifier = Modifier
                    .weight(1f)
                    .padding(start = 16.dp, top = 12.dp, bottom = if (text == null) 12.dp else 4.dp),
            ) {
                Text(
                    stringResource(R.string.spot_notes),
                    style = MaterialTheme.typography.labelLarge,
                    color = MaterialTheme.colorScheme.primary,
                )
                if (text == null) {
                    Text(
                        stringResource(R.string.notes_add),
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                } else {
                    Text(
                        text = text,
                        style = MaterialTheme.typography.bodyMedium,
                        maxLines = if (expanded) Int.MAX_VALUE else COLLAPSED_LINES,
                        overflow = TextOverflow.Ellipsis,
                        onTextLayout = { if (!expanded) overflows = it.hasVisualOverflow },
                    )
                }
            }
            IconButton(onClick = { editing = true }) {
                Icon(Icons.Filled.Edit, contentDescription = stringResource(R.string.notes_edit))
            }
        }
        if (text != null && (overflows || expanded)) {
            TextButton(onClick = { expanded = !expanded }, modifier = Modifier.padding(start = 4.dp)) {
                Text(stringResource(if (expanded) R.string.notes_show_less else R.string.notes_show_more))
            }
        }
    }

    if (editing) {
        NotesDialog(
            initial = notes,
            onSave = {
                editing = false
                onSave(it)
            },
            onDismiss = { editing = false },
        )
    }
}

@Composable
private fun NotesDialog(initial: String, onSave: (String) -> Unit, onDismiss: () -> Unit) {
    var value by rememberSaveable { mutableStateOf(initial) }
    AlertDialog(
        onDismissRequest = onDismiss,
        // Notes can be long, so the box takes the screen's width rather than a dialog's.
        properties = DialogProperties(usePlatformDefaultWidth = false),
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp),
        title = { Text(stringResource(R.string.spot_notes)) },
        text = {
            OutlinedTextField(
                value = value,
                onValueChange = { value = it },
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
                minLines = 4,
                modifier = Modifier.fillMaxWidth(),
            )
        },
        confirmButton = { TextButton(onClick = { onSave(value) }) { Text(stringResource(R.string.action_save)) } },
        dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.action_cancel)) } },
    )
}

/** Every web address in [text] as a link to open, "tui.nl/app" as well as "https://…". */
internal fun linkified(text: String, style: SpanStyle): AnnotatedString = buildAnnotatedString {
    val styles = TextLinkStyles(style.copy(textDecoration = TextDecoration.Underline))
    var at = 0
    for ((start, end, url) in webAddresses(text)) {
        append(text, at, start)
        withLink(LinkAnnotation.Url(url, styles)) { append(text, start, end) }
        at = end
    }
    append(text, at, text.length)
}

/** Where the web addresses are, and each as a full address; the domain of an e-mail is not one. */
internal fun webAddresses(text: String): List<Triple<Int, Int, String>> {
    val matcher = Patterns.WEB_URL.matcher(text)
    val found = mutableListOf<Triple<Int, Int, String>>()
    while (matcher.find()) {
        val start = matcher.start()
        var end = matcher.end()
        if (start > 0 && text[start - 1] == '@') continue
        // A sentence's full stop or a closing bracket after an address belongs to the sentence.
        while (end > start && text[end - 1] in ".,;:!?)") end--
        val address = text.substring(start, end)
        val full = if (address.contains("://")) address else "https://$address"
        found += Triple(start, end, full)
    }
    return found
}
