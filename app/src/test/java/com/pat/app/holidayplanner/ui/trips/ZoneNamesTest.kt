package com.pat.app.holidayplanner.ui.trips

import java.time.LocalDate
import java.util.Locale
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class ZoneNamesTest {

    private val winter = LocalDate.of(2026, 12, 20)
    private val summer = LocalDate.of(2026, 7, 1)

    @Test
    fun `a zone reads as its offset and name, with the offset of that day`() {
        Locale.setDefault(Locale.UK)
        assertEquals("UTC+1 · Central European Time", ZoneNames.label("Europe/Amsterdam", winter))
        assertEquals("UTC+2 · Central European Time", ZoneNames.label("Europe/Amsterdam", summer))
        assertEquals("UTC+5:30 · India Standard Time", ZoneNames.label("Asia/Kolkata", winter))
    }

    @Test
    fun `a zone is shortened to its abbreviation, or its offset where it has none`() {
        Locale.setDefault(Locale.US)
        assertEquals("UTC+1 · CET", ZoneNames.short("Europe/Amsterdam", winter))
        assertEquals("UTC+2 · CEST", ZoneNames.short("Europe/Amsterdam", summer))
        assertEquals("UTC+2 · EET", ZoneNames.short("Africa/Cairo", winter))
        assertEquals("UTC−5 · EST", ZoneNames.short("America/New_York", winter))
        assertEquals("UTC+1 · BST", ZoneNames.short("Europe/London", summer))
        assertEquals("UTC+9", ZoneNames.short("Asia/Tokyo", winter))
        assertEquals("", ZoneNames.short("", winter))
    }

    @Test
    fun `a city, a country or an offset finds the zone, and a city keeps its own clock`() {
        Locale.setDefault(Locale.UK)
        val choices = ZoneNames.choices(winter, Locale.UK)
        val cet = choices.first { it.name == "Central European Time" }

        assertEquals("Europe/Berlin", cet.matching("berlin")?.single()?.id)
        assertTrue(cet.matching("Germany").orEmpty().any { it.id == "Europe/Berlin" })
        assertNotNull(cet.matching("+1"))
        assertEquals(null, cet.matching("Tokyo"))
    }

    @Test
    fun `a country gives a clock to start a trip with`() {
        assertEquals("Europe/Berlin", ZoneNames.forCountry("de"))
        assertEquals("", ZoneNames.forCountry(""))
    }
}
