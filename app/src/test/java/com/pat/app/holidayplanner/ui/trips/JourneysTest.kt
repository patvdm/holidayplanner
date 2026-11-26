package com.pat.app.holidayplanner.ui.trips

import com.pat.app.holidayplanner.data.local.SyncMeta
import com.pat.app.holidayplanner.data.local.TripItemEntity
import com.pat.app.holidayplanner.data.local.TripItemRow
import com.pat.app.holidayplanner.data.repo.followingLeg
import com.pat.app.holidayplanner.domain.TripItemType
import java.time.Duration
import java.time.LocalDate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class JourneysTest {

    private val day1 = LocalDate.of(2026, 12, 20)
    private val day2 = day1.plusDays(1)

    @Test
    fun `legs that meet are one journey, shown on the day it starts, with the layover`() {
        val plan = listOf(
            leg("a", "Amsterdam", "Doha", "2026-12-20T21:00", "Europe/Amsterdam", "2026-12-21T05:30", "Asia/Qatar"),
            leg("b", "Doha", "Cape Town", "2026-12-21T07:35", "Asia/Qatar", "2026-12-21T15:40", "Africa/Johannesburg"),
        ).toPlan(day1, day2)

        val journey = plan.days[0].lines.single() as DayLine.Journey
        assertEquals(listOf("a", "b"), journey.legs.map { it.item.meta.id })
        assertEquals(listOf(Duration.ofMinutes(125)), journey.waits)
        // The second leg is not drawn again on the day it leaves.
        assertTrue(plan.days[1].lines.isEmpty())
        assertEquals(1, plan.days[1].entries.size)
    }

    @Test
    fun `trains chain the same way, and a flight can follow a train`() {
        val plan = listOf(
            leg("t1", "Amsterdam", "Utrecht", "2026-12-20T09:00", end = "2026-12-20T09:27", type = TripItemType.TRAIN),
            leg("t2", "Utrecht", "Cologne", "2026-12-20T09:45", end = "2026-12-20T12:10", type = TripItemType.TRAIN),
        ).toPlan(day1, day1)

        val journey = plan.days.single().lines.single() as DayLine.Journey
        assertEquals(listOf(Duration.ofMinutes(18)), journey.waits)
    }

    @Test
    fun `a flight back days later is its own line, not a change`() {
        val plan = listOf(
            leg("out", "Amsterdam", "Lisbon", "2026-12-20T10:00", end = "2026-12-20T12:30"),
            leg("back", "Lisbon", "Amsterdam", "2026-12-27T13:00", end = "2026-12-27T17:00"),
        ).toPlan(day1, day1.plusDays(7))

        assertTrue(plan.days.flatMap { it.lines }.all { it is DayLine.Single })
    }

    @Test
    fun `a leg leaving before the last one lands does not connect`() {
        val first = leg("a", "Amsterdam", "Doha", "2026-12-20T21:00", end = "2026-12-21T05:30").item
        val early = leg("b", "Doha", "Cape Town", "2026-12-21T04:00").item

        assertEquals(false, connects(first, early))
    }

    @Test
    fun `a next leg without times yet still joins when it is the same or next day`() {
        val first = leg("a", "Amsterdam", "Doha", "2026-12-20T21:00").item
        val next = leg("b", "doha ", "Cape Town", "2026-12-21").item

        assertTrue(connects(first, next))
        assertNull(wait(first, next))
    }

    @Test
    fun `the following leg leaves where the last one landed, on its day and clock, under the same booking`() {
        val first = leg("a", "Amsterdam", "Doha", "2026-12-20T21:00", end = "2026-12-21T05:30", endZone = "Asia/Qatar")
            .item.copy(bookingRef = "XK42P", title = "QR274")
        val blank = leg("b", "", "", "").item

        val next = followingLeg(first, blank)

        assertEquals("Doha", next.origin)
        assertEquals("", next.destination)
        assertEquals("2026-12-21", next.startLocal)
        assertEquals("Asia/Qatar", next.startTimeZone)
        assertEquals("Asia/Qatar", next.endTimeZone)
        assertEquals("XK42P", next.bookingRef)
        assertEquals("", next.title)
        assertEquals("b", next.meta.id)
    }

    @Suppress("LongParameterList")
    private fun leg(
        id: String,
        from: String,
        to: String,
        start: String,
        startZone: String = "Europe/Amsterdam",
        end: String = "",
        endZone: String = startZone,
        type: TripItemType = TripItemType.FLIGHT,
    ) = TripItemRow(
        item = TripItemEntity(
            meta = SyncMeta(id, 1, "u1", 1, "u1", 0, deleted = false, dirty = false),
            tripId = "t1",
            type = type,
            title = "",
            origin = from,
            destination = to,
            startLocal = start,
            startTimeZone = startZone,
            endLocal = end,
            endTimeZone = endZone,
            spotId = "",
            routeId = "",
            bookingRef = "",
            notes = "",
        ),
        spotName = null,
        spotPriority = null,
        spotStatus = null,
        spotType = null,
        spotMarks = null,
        spotImageUrl = null,
        spotOpeningHours = null,
        routeName = null,
        routeCompleted = null,
        routeCityName = null,
        routeStopCount = 0,
    )
}
