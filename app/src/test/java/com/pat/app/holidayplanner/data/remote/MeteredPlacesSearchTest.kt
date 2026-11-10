package com.pat.app.holidayplanner.data.remote

import com.pat.app.holidayplanner.domain.OpeningHours
import com.pat.app.holidayplanner.domain.UsageCounts
import java.io.IOException
import java.time.LocalDate
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class MeteredPlacesSearchTest {

    private val today = LocalDate.of(2026, 11, 10)
    private val fromGoogle = OpeningHours(today, always = true, periods = emptyList())
    private val fromBackend = OpeningHours.unknown(today)

    private object Session : PlacesSession

    private class FakeGoogle(private val hours: OpeningHours, private val reachable: Boolean = true) : PlacesSearch {
        var hoursAsked = 0
        override val isConfigured = true
        override fun newSession(): PlacesSession = Session

        override suspend fun predictions(
            query: String,
            session: PlacesSession,
            biasLat: Double?,
            biasLng: Double?,
            countryIso: String,
        ): Result<List<PlacePrediction>> =
            if (reachable) Result.success(emptyList()) else Result.failure(IOException("offline"))

        override suspend fun details(googlePlaceId: String, session: PlacesSession): Result<PlaceDetails> =
            Result.success(PlaceDetails(googlePlaceId, address = "", lat = null, lng = null, components = emptyList()))

        override suspend fun openingHours(googlePlaceId: String): Result<OpeningHours> {
            hoursAsked++
            return Result.success(hours)
        }

        override suspend fun findPlaceId(name: String, lat: Double, lng: Double): Result<String?> = Result.success(null)
    }

    private class FakeBackend(private val answer: Result<OpeningHours>) : HoursBackend {
        override suspend fun openingHours(googlePlaceId: String): Result<OpeningHours> = answer
    }

    private class Tally : UsageCounter {
        val kinds = mutableListOf<String>()
        override suspend fun count(kind: String) {
            kinds += kind
        }
    }

    private fun refused(reason: String) =
        Result.failure<OpeningHours>(SheetsException("Backend error: $reason", reason = reason))

    @Test
    fun `search and picks are counted when Google answers`() = runTest {
        val tally = Tally()
        val search = MeteredPlacesSearch(FakeGoogle(fromGoogle), FakeBackend(Result.success(fromBackend)), tally)
        search.predictions("bled", Session)
        search.predictions("bled c", Session)
        search.details("place", Session)
        search.findPlaceId("Bled Castle", 46.0, 14.0)
        assertEquals(
            listOf(UsageCounts.AUTOCOMPLETE, UsageCounts.AUTOCOMPLETE, UsageCounts.DETAILS, UsageCounts.FIND),
            tally.kinds,
        )
    }

    @Test
    fun `a search Google never answered is not counted`() = runTest {
        val tally = Tally()
        val google = FakeGoogle(fromGoogle, reachable = false)
        MeteredPlacesSearch(google, FakeBackend(Result.success(fromBackend)), tally).predictions("bled", Session)
        assertTrue(tally.kinds.isEmpty())
    }

    @Test
    fun `hours come from the backend and the phone does not ask Google`() = runTest {
        val google = FakeGoogle(fromGoogle)
        val tally = Tally()
        val hours = MeteredPlacesSearch(google, FakeBackend(Result.success(fromBackend)), tally).openingHours("place")
        assertEquals(fromBackend, hours.getOrThrow())
        assertEquals(0, google.hoursAsked)
        assertTrue(tally.kinds.isEmpty())
    }

    @Test
    fun `at the monthly limit nothing is asked of Google`() = runTest {
        val google = FakeGoogle(fromGoogle)
        val hours = MeteredPlacesSearch(google, FakeBackend(refused("hours_limit")), Tally()).openingHours("place")
        assertTrue(hours.exceptionOrNull() is HoursLimitException)
        assertEquals(0, google.hoursAsked)
    }

    @Test
    fun `a backend out of reach is a failure, not a reason to go round it`() = runTest {
        val google = FakeGoogle(fromGoogle)
        val offline = FakeBackend(Result.failure(IOException("offline")))
        assertTrue(MeteredPlacesSearch(google, offline, Tally()).openingHours("place").isFailure)
        assertEquals(0, google.hoursAsked)
    }

    @Test
    fun `a backend without hours sends the phone to Google, counted`() = runTest {
        val google = FakeGoogle(fromGoogle)
        val tally = Tally()
        val hours = MeteredPlacesSearch(google, FakeBackend(refused("unknown_action")), tally).openingHours("place")
        assertEquals(fromGoogle, hours.getOrThrow())
        assertEquals(listOf(UsageCounts.HOURS_DIRECT), tally.kinds)
    }
}
