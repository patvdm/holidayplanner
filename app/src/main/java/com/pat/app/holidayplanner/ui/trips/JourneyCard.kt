package com.pat.app.holidayplanner.ui.trips

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.pat.app.holidayplanner.R
import com.pat.app.holidayplanner.data.local.TripItemEntity
import com.pat.app.holidayplanner.data.local.TripItemRow
import com.pat.app.holidayplanner.domain.LocalTimes
import com.pat.app.holidayplanner.domain.TripItemType
import java.time.Duration

private const val DOT = " · "
private const val ARROW = " → "

/**
 * A journey with changes, as one card: where it goes from and to by way of the changes, when it
 * leaves and how long it all takes, then each leg (tap to edit it) with the wait between them.
 */
@Composable
fun JourneyCard(journey: DayLine.Journey, onOpenLeg: (String) -> Unit, onRemoveLeg: (String) -> Unit) {
    val legs = journey.legs.map(TripItemRow::item)
    val first = legs.first()
    val last = legs.last()
    val kinds = legs.map(TripItemEntity::type).toSet()
    val label = kinds.singleOrNull()?.label() ?: R.string.trip_journey

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(start = 16.dp, top = 10.dp, bottom = 10.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        KindIcon(first.type.icon())
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(
                text = stringResource(label).uppercase(),
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.tertiary,
            )
            Text(
                text = (listOf(first.origin) + legs.map(TripItemEntity::destination))
                    .filter { it.isNotBlank() }
                    .joinToString(ARROW),
                style = MaterialTheme.typography.titleMedium,
            )
            val changes = legs.size - 1
            Text(
                text = listOfNotNull(
                    LocalTimes.timeOfDay(first.startLocal).takeIf { it.isNotBlank() },
                    LocalTimes.elapsed(first.startLocal, first.startTimeZone, last.endLocal, last.endTimeZone)
                        ?.let(LocalTimes::formatDuration),
                    pluralStringResource(R.plurals.trip_changes, changes, changes),
                ).joinToString(DOT),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            journey.legs.forEachIndexed { index, row ->
                val id = row.item.meta.id
                LegLine(row.item, onOpen = { onOpenLeg(id) }, onRemove = { onRemoveLeg(id) })
                if (index < journey.waits.size) WaitLine(row.item, journey.legs[index + 1].item, journey.waits[index])
            }
        }
    }
}

/** "KL1691 · 22:00–06:15 · Amsterdam → Doha", tappable, with its own remove menu. */
@Composable
private fun LegLine(leg: TripItemEntity, onOpen: () -> Unit, onRemove: () -> Unit) {
    val times = listOf(LocalTimes.timeOfDay(leg.startLocal), LocalTimes.timeOfDay(leg.endLocal))
        .filter { it.isNotBlank() }
        .joinToString("–")
    val places = listOf(leg.origin, leg.destination).filter { it.isNotBlank() }.joinToString(ARROW)
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onOpen),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = listOf(leg.title, times, places).filter { it.isNotBlank() }.joinToString(DOT)
                .ifBlank { stringResource(leg.type.label()) },
            style = MaterialTheme.typography.bodyMedium,
            modifier = Modifier.weight(1f),
        )
        RemoveMenu(onRemove)
    }
}

/** The wait at a change: "2h 05m layover in Doha", or for a train "25m to change in Utrecht". */
@Composable
private fun WaitLine(arriving: TripItemEntity, leaving: TripItemEntity, wait: Duration?) {
    val place = leaving.origin
    val byTrain = arriving.type == TripItemType.TRAIN && leaving.type == TripItemType.TRAIN
    val text = when {
        wait == null && byTrain -> stringResource(R.string.trip_change_in, place)
        wait == null -> stringResource(R.string.trip_layover_in, place)
        byTrain -> stringResource(R.string.trip_change_wait, LocalTimes.formatDuration(wait), place)
        else -> stringResource(R.string.trip_layover_wait, LocalTimes.formatDuration(wait), place)
    }
    Text(
        text = text,
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.tertiary,
        modifier = Modifier.padding(start = 12.dp),
    )
}
