package com.pat.app.holidayplanner.ui.trips

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DatePicker
import androidx.compose.material3.DatePickerDialog
import androidx.compose.material3.DateRangePicker
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TimePicker
import androidx.compose.material3.rememberDatePickerState
import androidx.compose.material3.rememberDateRangePickerState
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.material3.rememberTimePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.pat.app.holidayplanner.R
import com.pat.app.holidayplanner.domain.LocalTimes
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneOffset

private const val ZONE_LIST_MAX_HEIGHT_DP = 420
private val COMPACT = PaddingValues(horizontal = 12.dp, vertical = 8.dp)

/**
 * A moment on a trip: a date, a time, and the clock it is written against.
 *
 * The zone sits next to the time on purpose. A flight lands at a local time in a place with its own
 * clock, and hiding which clock that is makes the number meaningless.
 */
@Composable
fun DateTimeField(
    label: String,
    local: String,
    zone: String,
    onChange: (local: String, zone: String) -> Unit,
) {
    var pickingDate by remember { mutableStateOf(false) }
    var pickingTime by remember { mutableStateOf(false) }
    var pickingZone by remember { mutableStateOf(false) }

    // A day may be known before its time is: an item put on a day starts as a bare date.
    val date = LocalTimes.dateOf(local)
    val moment = LocalTimes.parse(local)

    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(label, style = MaterialTheme.typography.labelMedium)
        // One line: the day, the time and its clock, in the order they are read. The clock gives
        // way first when the line is narrow, since its offset, shown first, says enough on its own.
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
            OutlinedButton(onClick = { pickingDate = true }, contentPadding = COMPACT) {
                Text(
                    text = date?.let(LocalTimes::formatDay) ?: stringResource(R.string.trip_pick_date),
                    maxLines = 1,
                )
            }
            OutlinedButton(onClick = { pickingTime = true }, enabled = date != null, contentPadding = COMPACT) {
                Text(
                    text = moment?.let { LocalTimes.timeOfDay(local) } ?: stringResource(R.string.trip_pick_time),
                    maxLines = 1,
                )
            }
            OutlinedButton(
                onClick = { pickingZone = true },
                contentPadding = COMPACT,
                modifier = Modifier.weight(1f, fill = false),
            ) {
                Text(
                    text = ZoneNames.short(zone, date).ifBlank { stringResource(R.string.trip_pick_zone) },
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }

    if (pickingDate) {
        DatePickerSheet(
            initial = date,
            onPick = { picked ->
                pickingDate = false
                val time = moment?.toLocalTime()
                val written = if (time == null) {
                    LocalTimes.writeDate(picked)
                } else {
                    LocalTimes.write(LocalDateTime.of(picked, time))
                }
                onChange(written, zone)
            },
            onDismiss = { pickingDate = false },
        )
    }

    if (pickingTime && date != null) {
        TimePickerDialog(
            initial = moment ?: date.atTime(DEFAULT_HOUR, 0),
            onPick = { hour, minute ->
                pickingTime = false
                onChange(LocalTimes.write(date.atTime(hour, minute)), zone)
            },
            onDismiss = { pickingTime = false },
        )
    }

    if (pickingZone) {
        ZonePickerSheet(
            at = date,
            onPick = {
                pickingZone = false
                onChange(local, it)
            },
            onDismiss = { pickingZone = false },
        )
    }
}

private const val DEFAULT_HOUR = 9

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun DatePickerSheet(initial: LocalDate?, onPick: (LocalDate) -> Unit, onDismiss: () -> Unit) {
    // The picker works in UTC millis, so the date is converted at that boundary and nowhere else.
    val state = rememberDatePickerState(
        initialSelectedDateMillis = initial?.atStartOfDay(ZoneOffset.UTC)?.toInstant()?.toEpochMilli(),
    )

    DatePickerDialog(
        onDismissRequest = onDismiss,
        confirmButton = {
            TextButton(
                onClick = {
                    val millis = state.selectedDateMillis
                    if (millis != null) {
                        onPick(Instant.ofEpochMilli(millis).atZone(ZoneOffset.UTC).toLocalDate())
                    } else {
                        onDismiss()
                    }
                },
            ) {
                Text(stringResource(R.string.action_save))
            }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.action_cancel)) } },
    ) {
        DatePicker(state = state)
    }
}

/**
 * A trip's first and last day, picked in one go: a tap on the first day, another on the last. A
 * single tap is a one-day trip.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun DateRangePickerSheet(
    start: LocalDate?,
    end: LocalDate?,
    onPick: (start: LocalDate, end: LocalDate) -> Unit,
    onDismiss: () -> Unit,
) {
    val state = rememberDateRangePickerState(
        initialSelectedStartDateMillis = start?.let(::utcMillis),
        initialSelectedEndDateMillis = end?.let(::utcMillis),
    )

    DatePickerDialog(
        onDismissRequest = onDismiss,
        confirmButton = {
            TextButton(
                onClick = {
                    val from = state.selectedStartDateMillis?.let(::utcDate)
                    if (from != null) {
                        onPick(from, state.selectedEndDateMillis?.let(::utcDate) ?: from)
                    } else {
                        onDismiss()
                    }
                },
            ) {
                Text(stringResource(R.string.action_save))
            }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.action_cancel)) } },
    ) {
        DateRangePicker(state = state, modifier = Modifier.weight(1f))
    }
}

/** A trip's dates on one button, "Sat 28 Nov 2026 – Wed 2 Dec 2026". */
@Composable
fun DateRangeButton(start: LocalDate?, end: LocalDate?, onClick: () -> Unit, modifier: Modifier = Modifier) {
    OutlinedButton(onClick = onClick, modifier = modifier) {
        Text(
            text = when {
                start == null -> stringResource(R.string.trip_pick_dates)
                end == null || end == start -> LocalTimes.formatDay(start)
                else -> stringResource(R.string.trip_date_range, LocalTimes.formatDay(start), LocalTimes.formatDay(end))
            },
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

// The pickers work in UTC millis, so dates are converted at that boundary and nowhere else.
private fun utcMillis(date: LocalDate): Long = date.atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli()

private fun utcDate(millis: Long): LocalDate = Instant.ofEpochMilli(millis).atZone(ZoneOffset.UTC).toLocalDate()

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun TimePickerDialog(
    initial: LocalDateTime,
    onPick: (hour: Int, minute: Int) -> Unit,
    onDismiss: () -> Unit,
) {
    val state = rememberTimePickerState(initialHour = initial.hour, initialMinute = initial.minute, is24Hour = true)

    AlertDialog(
        onDismissRequest = onDismiss,
        text = { TimePicker(state = state) },
        confirmButton = {
            TextButton(onClick = { onPick(state.hour, state.minute) }) {
                Text(stringResource(R.string.action_save))
            }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.action_cancel)) } },
    )
}

/**
 * Time zones by name and offset, "Central European Time · UTC+1", with their cities under them.
 * Searching finds a city, a country, a zone's name or an offset ("+1", "UTC+5:30"); picking a row
 * found through a city keeps that city's own clock.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ZonePickerSheet(at: LocalDate?, onPick: (String) -> Unit, onDismiss: () -> Unit) {
    var query by remember { mutableStateOf("") }
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val choices = remember(at) { ZoneNames.choices(at) }
    val matches = remember(query, choices) {
        choices.mapNotNull { choice -> choice.matching(query)?.let { choice to it } }
    }

    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = sheetState) {
        OutlinedTextField(
            value = query,
            onValueChange = { query = it },
            label = { Text(stringResource(R.string.trip_search_zone)) },
            singleLine = true,
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp),
        )
        LazyColumn(modifier = Modifier.heightIn(max = ZONE_LIST_MAX_HEIGHT_DP.dp)) {
            items(matches, key = { (choice, _) -> "${choice.name}|${choice.offsetSeconds}" }) { (choice, places) ->
                ZoneRow(choice, places, onClick = { onPick(places.first().id) })
            }
        }
    }
}

private const val CITIES_SHOWN = 4

@Composable
private fun ZoneRow(choice: ZoneChoice, places: List<ZonePlace>, onClick: () -> Unit) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 10.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(choice.name, style = MaterialTheme.typography.bodyLarge, modifier = Modifier.weight(1f))
            Text(choice.offset, style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary)
        }
        val shown = places.take(CITIES_SHOWN).joinToString(", ") { it.city }
        val more = places.size - CITIES_SHOWN
        Text(
            text = if (more > 0) stringResource(R.string.trip_zone_cities_more, shown, more) else shown,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}
