package com.pat.app.holidayplanner.data.remote

import com.pat.app.holidayplanner.domain.OpeningHours
import com.pat.app.holidayplanner.domain.UsageCounts

/** Opening hours asked through the backend, which keeps count and shares answers between people. */
interface HoursBackend {
    suspend fun openingHours(googlePlaceId: String): Result<OpeningHours>
}

/** Notes one request to Google of the given kind (see [UsageCounts]). */
interface UsageCounter {
    suspend fun count(kind: String)
}

/** This month's opening-hours lookups are used up; nothing was asked of Google. */
class HoursLimitException : Exception("This month's opening-hours lookups are used up")

/** What a backend answers when it has no opening hours to offer at all, as the old sheet does. */
private val NOT_OFFERED = setOf("unknown_action", "hours_unconfigured", "no_database")

private const val LIMIT_REACHED = "hours_limit"

/**
 * Google Places with a tally. Search and picks go straight to Google from the phone, since a
 * detour would slow every keystroke, and are only counted. Opening hours, the one request that can
 * cost money, go through the backend, which stops at a monthly limit; only a backend that does not
 * offer them at all sends the phone to Google itself.
 */
class MeteredPlacesSearch(
    private val google: PlacesSearch,
    private val backend: HoursBackend,
    private val usage: UsageCounter,
) : PlacesSearch {

    override val isConfigured: Boolean get() = google.isConfigured

    override fun newSession(): PlacesSession = google.newSession()

    override suspend fun predictions(
        query: String,
        session: PlacesSession,
        biasLat: Double?,
        biasLng: Double?,
        countryIso: String,
    ): Result<List<PlacePrediction>> =
        google.predictions(query, session, biasLat, biasLng, countryIso).counted(UsageCounts.AUTOCOMPLETE)

    override suspend fun details(googlePlaceId: String, session: PlacesSession): Result<PlaceDetails> =
        google.details(googlePlaceId, session).counted(UsageCounts.DETAILS)

    override suspend fun findPlaceId(name: String, lat: Double, lng: Double): Result<String?> =
        google.findPlaceId(name, lat, lng).counted(UsageCounts.FIND)

    override suspend fun openingHours(googlePlaceId: String): Result<OpeningHours> {
        val answer = backend.openingHours(googlePlaceId)
        val refusal = (answer.exceptionOrNull() as? SheetsException)?.reason.orEmpty()
        return when {
            refusal == LIMIT_REACHED -> Result.failure(HoursLimitException())
            refusal in NOT_OFFERED -> google.openingHours(googlePlaceId).counted(UsageCounts.HOURS_DIRECT)
            else -> answer
        }
    }

    private suspend fun <T> Result<T>.counted(kind: String): Result<T> {
        if (isSuccess) usage.count(kind)
        return this
    }
}
