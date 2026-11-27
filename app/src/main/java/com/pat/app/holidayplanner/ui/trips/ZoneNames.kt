package com.pat.app.holidayplanner.ui.trips

import android.icu.text.TimeZoneNames
import android.icu.util.TimeZone
import com.pat.app.holidayplanner.domain.LocalTimes
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.util.Locale
import kotlin.math.abs

private const val SECONDS_PER_HOUR = 3600
private const val SECONDS_PER_MINUTE = 60
private const val NOON = 12

/** One city's clock in the picker, with the country it is in so either can be searched for. */
data class ZonePlace(val id: String, val city: String, val country: String)

/**
 * One time zone as people know it, "Central European Time, UTC+1", with every city that keeps it.
 * Cities share a row when they share both the name and the offset on the day in question.
 */
data class ZoneChoice(val name: String, val offset: String, val offsetSeconds: Int, val places: List<ZonePlace>)

/**
 * Time zones by their names, not their database ids: "Europe/Amsterdam" reads like a place, and
 * the question being answered is which clock. Android's own ICU data does the naming.
 */
object ZoneNames {

    /** "UTC+1 · Central European Time", at the offset in force on [at] (today when unknown). */
    fun label(zoneId: String, at: LocalDate?): String {
        val zone = LocalTimes.zoneOf(zoneId) ?: return ""
        val instant = instantOn(zone, at)
        val name = nameOf(zoneId, instant)
        val offset = offsetLabel(zone.rules.getOffset(instant).totalSeconds)
        return if (name.isBlank()) offset else "$offset · $name"
    }

    /**
     * The zone's abbreviation and offset on [at], "CET · UTC+1" or "CEST · UTC+2", short enough
     * to sit beside a date and a time; only the offset, "UTC+5:30", where no abbreviation is in use.
     *
     * ICU only keeps abbreviations a locale's own people read without doubt, so British English has
     * CET and EET while American English has EST; asking a few English locales after the phone's
     * own finds most of the ones a traveller meets.
     */
    fun short(zoneId: String, at: LocalDate?): String {
        val zone = LocalTimes.zoneOf(zoneId) ?: return ""
        val instant = instantOn(zone, at)
        val type = if (zone.rules.isDaylightSavings(instant)) {
            TimeZoneNames.NameType.SHORT_DAYLIGHT
        } else {
            TimeZoneNames.NameType.SHORT_STANDARD
        }
        val id = TimeZone.getCanonicalID(zoneId) ?: zoneId
        val millis = instant.toEpochMilli()
        val offset = offsetLabel(zone.rules.getOffset(instant).totalSeconds)
        val abbreviation = (listOf(Locale.getDefault()) + abbreviationLocales)
            .firstNotNullOfOrNull { locale ->
                TimeZoneNames.getInstance(locale).getDisplayName(id, type, millis)
                    ?.takeIf { it.isNotBlank() && !it.startsWith("GMT+") && !it.startsWith("GMT-") }
            }
        return if (abbreviation == null || abbreviation == offset) offset else "$abbreviation · $offset"
    }

    private val abbreviationLocales = listOf(
        Locale.UK, Locale.US, Locale("en", "AU"), Locale("en", "NZ"), Locale("en", "IN"), Locale.CANADA,
    )

    /** A clock of the country [isoCode], for a trip with nothing timed yet; blank when unknown. */
    fun forCountry(isoCode: String): String {
        if (isoCode.isBlank()) return ""
        return TimeZone.getAvailableIDs(TimeZone.SystemTimeZoneType.CANONICAL_LOCATION, isoCode.uppercase(), null)
            .firstOrNull { LocalTimes.zoneOf(it) != null }
            .orEmpty()
    }

    /** Every zone with a city, grouped as people name them, in offset order west to east. */
    fun choices(at: LocalDate?, locale: Locale = Locale.getDefault()): List<ZoneChoice> {
        val ids = TimeZone.getAvailableIDs(TimeZone.SystemTimeZoneType.CANONICAL_LOCATION, null, null)
        return ids.mapNotNull { id ->
            val zone = LocalTimes.zoneOf(id) ?: return@mapNotNull null
            val instant = instantOn(zone, at)
            val seconds = zone.rules.getOffset(instant).totalSeconds
            val name = nameOf(id, instant, locale).ifBlank { offsetLabel(seconds) }
            Triple(name, seconds, ZonePlace(id, LocalTimes.zoneLabel(id), countryOf(id, locale)))
        }
            .groupBy({ it.first to it.second }, { it.third })
            .map { (key, places) ->
                ZoneChoice(key.first, offsetLabel(key.second), key.second, places.sortedBy { it.city })
            }
            .sortedWith(compareBy({ it.offsetSeconds }, { it.name }))
    }

    /** "UTC+1", "UTC+5:30", "UTC−3", or "UTC" itself. */
    fun offsetLabel(totalSeconds: Int): String {
        if (totalSeconds == 0) return "UTC"
        val sign = if (totalSeconds > 0) "+" else "−"
        val hours = abs(totalSeconds) / SECONDS_PER_HOUR
        val minutes = abs(totalSeconds) % SECONDS_PER_HOUR / SECONDS_PER_MINUTE
        return if (minutes == 0) "UTC$sign$hours" else "UTC$sign$hours:%02d".format(minutes)
    }

    private fun instantOn(zone: ZoneId, at: LocalDate?): Instant =
        at?.atTime(NOON, 0)?.atZone(zone)?.toInstant() ?: Instant.now()

    /**
     * The generic name, "Central European Time", which holds summer and winter alike; a zone that
     * never changes its clocks only has a standard one, "India Standard Time".
     */
    private fun nameOf(zoneId: String, instant: Instant, locale: Locale = Locale.getDefault()): String {
        val names = TimeZoneNames.getInstance(locale)
        val id = TimeZone.getCanonicalID(zoneId) ?: zoneId
        val millis = instant.toEpochMilli()
        return names.getDisplayName(id, TimeZoneNames.NameType.LONG_GENERIC, millis)
            ?: names.getDisplayName(id, TimeZoneNames.NameType.LONG_STANDARD, millis)
            ?: ""
    }

    private fun countryOf(zoneId: String, locale: Locale): String {
        val region = runCatching { TimeZone.getRegion(zoneId) }.getOrNull().orEmpty()
        // "001" and the like are the world or a continent, not a country.
        if (region.length != 2) return ""
        return Locale("", region).getDisplayCountry(locale)
    }
}

/** True when [needle] is in the name, the offset, or one of the cities or countries. */
internal fun ZoneChoice.matching(needle: String): List<ZonePlace>? {
    if (needle.isBlank()) return places
    val wanted = needle.trim()
    val offsetWords = listOf(offset, offset.replace("UTC", "GMT"), offset.removePrefix("UTC"))
        .map { it.replace('−', '-') }
    val whole = name.contains(wanted, ignoreCase = true) ||
        offsetWords.any { it.equals(wanted.replace('−', '-'), ignoreCase = true) }
    val places = places.filter {
        it.city.contains(wanted, ignoreCase = true) || it.country.contains(wanted, ignoreCase = true)
    }
    return when {
        places.isNotEmpty() -> places
        whole -> this.places
        else -> null
    }
}
