package com.pat.app.holidayplanner.ui.trips

import com.pat.app.holidayplanner.data.local.TripItemEntity
import com.pat.app.holidayplanner.data.local.TripItemRow
import com.pat.app.holidayplanner.domain.LocalTimes
import java.time.Duration
import java.time.LocalDate
import java.time.temporal.ChronoUnit
import java.util.TreeSet

/** Longer than any holiday; a stray end date a year out does not become four hundred headers. */
private const val MAX_PLANNED_DAYS = 120

/** The longest wait between two legs that still makes them one journey rather than two trips. */
private val MAX_CONNECTION: Duration = Duration.ofHours(24)

/** What a day shows, one line at a time: a single item, or the legs of one journey together. */
sealed interface DayLine {
    val key: String

    data class Single(val row: TripItemRow) : DayLine {
        override val key: String get() = row.item.meta.id
    }

    /**
     * Flights or trains that follow on: each leg arrives where the next leaves, within a day.
     * [waits] has one entry per change, between leg i and leg i + 1; null when a time is missing.
     */
    data class Journey(val legs: List<TripItemRow>, val waits: List<Duration?>) : DayLine {
        override val key: String get() = "journey-${legs.first().item.meta.id}"
    }
}

/**
 * One day of a trip, with everything on it in the order it happens. [lines] is how the day is
 * shown: the legs of a journey are drawn together under the day it starts, even when a later leg
 * leaves the next day.
 */
data class TripDay(
    val date: LocalDate,
    val entries: List<TripItemRow>,
    val lines: List<DayLine> = entries.map { DayLine.Single(it) },
)

/** The days of a trip, and the items that have not been given a day. */
data class TripPlan(val days: List<TripDay>, val undated: List<TripItemRow>)

/**
 * Lays a trip's items out by day.
 *
 * Every day between the trip's dates is present whether or not anything is on it yet, because the
 * point of the screen is to fill the empty ones. An item dated outside that range still gets its
 * day, so nothing planned is ever hidden; an item with no date at all waits at the bottom.
 */
fun List<TripItemRow>.toPlan(start: LocalDate?, end: LocalDate?): TripPlan {
    val byDay = mutableMapOf<LocalDate, MutableList<TripItemRow>>()
    val undated = mutableListOf<TripItemRow>()
    forEach { row ->
        val date = dayOf(row)
        if (date == null) undated += row else byDay.getOrPut(date) { mutableListOf() } += row
    }

    val dates = TreeSet(byDay.keys)
    dates += datesBetween(start, end)

    val journeys = journeysIn(filter { dayOf(it) != null })
    val headOf = journeys.associateBy { it.legs.first().item.meta.id }
    val inJourney = journeys.flatMap { journey -> journey.legs.map { it.item.meta.id } }.toSet()

    return TripPlan(
        days = dates.map { date ->
            val entries = byDay[date].orEmpty().sortedWith(withinDay)
            val lines = entries.mapNotNull { row ->
                val id = row.item.meta.id
                headOf[id] ?: if (id in inJourney) null else DayLine.Single(row)
            }
            TripDay(date, entries, lines)
        },
        undated = undated.sortedBy { it.title.lowercase() },
    )
}

private fun dayOf(row: TripItemRow): LocalDate? =
    LocalTimes.dateOf(row.item.startLocal) ?: LocalTimes.dateOf(row.item.endLocal)

/**
 * Chains flights and trains into journeys of two or more legs. Legs are taken in departure order
 * and each one joins the journey whose last leg it follows on from, if any.
 */
internal fun journeysIn(rows: List<TripItemRow>): List<DayLine.Journey> {
    val chains = mutableListOf<MutableList<TripItemRow>>()
    rows.filter { it.item.type.isJourney }.sortedWith(byDeparture).forEach { leg ->
        val chain = chains.lastOrNull { connects(it.last().item, leg.item) }
        if (chain != null) chain += leg else chains += mutableListOf(leg)
    }
    return chains.filter { it.size > 1 }.map { legs ->
        DayLine.Journey(legs, legs.zipWithNext { a, b -> wait(a.item, b.item) })
    }
}

/** How long between [first] arriving and [next] leaving, by the real clocks; null when unknown. */
fun wait(first: TripItemEntity, next: TripItemEntity): Duration? = LocalTimes.elapsed(
    first.endLocal,
    first.endTimeZone.ifBlank { first.startTimeZone },
    next.startLocal,
    next.startTimeZone,
)

/**
 * True when [next] carries on from [first]: it leaves from where [first] arrived, after it lands,
 * and within a day. When a time is still missing, the two must at least be a day apart or less.
 */
fun connects(first: TripItemEntity, next: TripItemEntity): Boolean {
    if (!samePlace(first.destination, next.origin)) return false
    val wait = wait(first, next)
    return if (wait != null) !wait.isNegative && wait <= MAX_CONNECTION else nextDayAtMost(first, next)
}

private fun nextDayAtMost(first: TripItemEntity, next: TripItemEntity): Boolean {
    val landed = LocalTimes.dateOf(first.endLocal) ?: LocalTimes.dateOf(first.startLocal)
    val leaves = LocalTimes.dateOf(next.startLocal)
    return landed != null && leaves != null && ChronoUnit.DAYS.between(landed, leaves) in 0..1
}

private fun samePlace(a: String, b: String): Boolean =
    a.isNotBlank() && a.trim().equals(b.trim(), ignoreCase = true)

/** Departure order: by day, then by time with untimed legs last, then in the order they were added. */
private val byDeparture = compareBy<TripItemRow>(
    { dayOf(it) },
    { LocalTimes.timeOfDay(it.item.startLocal).isEmpty() },
    { LocalTimes.timeOfDay(it.item.startLocal) },
    { it.item.meta.createdAt },
)

private fun datesBetween(start: LocalDate?, end: LocalDate?): List<LocalDate> {
    val first = start ?: end ?: return emptyList()
    val last = end ?: first
    if (last.isBefore(first)) return listOf(first)
    return generateSequence(first) { it.plusDays(1) }
        .takeWhile { !it.isAfter(last) }
        .take(MAX_PLANNED_DAYS)
        .toList()
}

/**
 * Within a day: anything with a time of day first, in time order, then the rest in the order they
 * were added, which is the order they were planned in.
 */
private val withinDay = compareBy<TripItemRow>(
    { LocalTimes.timeOfDay(it.item.startLocal).isEmpty() },
    { LocalTimes.timeOfDay(it.item.startLocal) },
    { it.item.meta.createdAt },
)
