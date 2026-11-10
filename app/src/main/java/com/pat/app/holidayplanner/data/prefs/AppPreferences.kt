package com.pat.app.holidayplanner.data.prefs

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.longPreferencesKey
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import com.pat.app.holidayplanner.data.sync.SyncOutcomeStore
import com.pat.app.holidayplanner.domain.MapPinFilter
import com.pat.app.holidayplanner.domain.MapView
import com.pat.app.holidayplanner.domain.SortMode
import com.pat.app.holidayplanner.domain.SortScope
import com.pat.app.holidayplanner.domain.ThemeMode
import com.pat.app.holidayplanner.domain.UsageCounts
import com.pat.app.holidayplanner.domain.UsageKey
import java.util.UUID
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map

private val Context.dataStore: DataStore<Preferences> by preferencesDataStore(name = "holiday_planner_prefs")

/** Backend URL and secret entered in Settings → Advanced. Blank means "use BuildConfig". */
data class BackendOverride(val url: String, val secret: String)

/** How the last sync run ended. Losing this is harmless, so it lives outside the database. */
data class SyncOutcome(val lastSuccessAt: Long?, val lastError: String?)

/**
 * Local-only preferences. Nothing here is synced, and nothing here is needed to rebuild the data:
 * `lastServerTime` deliberately lives in the database instead, next to the rows it describes.
 */
class AppPreferences(context: Context) : SyncOutcomeStore {
    private val store = context.dataStore

    /** Null until onboarding picks a user. Every local write is attributed to this id. */
    val currentUserId: Flow<String?> = store.data.map { prefs ->
        prefs[KEY_CURRENT_USER_ID]?.takeIf(String::isNotBlank)
    }

    val backendOverride: Flow<BackendOverride> = store.data.map { prefs ->
        BackendOverride(
            url = prefs[KEY_BACKEND_URL].orEmpty(),
            secret = prefs[KEY_BACKEND_SECRET].orEmpty(),
        )
    }

    val syncOutcome: Flow<SyncOutcome> = store.data.map { prefs ->
        SyncOutcome(
            lastSuccessAt = prefs[KEY_LAST_SYNC_AT],
            lastError = prefs[KEY_LAST_SYNC_ERROR]?.takeIf(String::isNotBlank),
        )
    }

    /** The sort mode chosen for one list. Unknown or unset values fall back to manual order. */
    /** Whether this phone has run the spots' automatic pictures through the latest search once. */
    val spotPictureRecheckDone: Flow<Boolean> = store.data.map { prefs -> prefs[KEY_SPOT_PICTURE_RECHECK] == true }

    suspend fun markSpotPictureRecheckDone() {
        store.edit { it[KEY_SPOT_PICTURE_RECHECK] = true }
    }

    val placePictureRetryDone: Flow<Boolean> = store.data.map { prefs -> prefs[KEY_PLACE_PICTURE_RETRY] == true }

    suspend fun markPlacePictureRetryDone() {
        store.edit { it[KEY_PLACE_PICTURE_RETRY] = true }
    }

    /** Dark unless Light or Match phone was picked in Settings. */
    val themeMode: Flow<ThemeMode> = store.data.map { prefs -> ThemeMode.fromPref(prefs[KEY_THEME_MODE]) }

    suspend fun setThemeMode(mode: ThemeMode) {
        store.edit { it[KEY_THEME_MODE] = mode.name }
    }

    /** Where the map was last looking; null until it has been moved once. */
    val mapView: Flow<MapView?> = store.data.map { prefs -> MapView.parse(prefs[KEY_MAP_VIEW]) }

    suspend fun setMapView(view: MapView) {
        store.edit { it[KEY_MAP_VIEW] = view.format() }
    }

    /** Whether the map draws the route lines, walked ones in grey. On until switched off. */
    val mapShowsRoutes: Flow<Boolean> = store.data.map { prefs -> prefs[KEY_MAP_SHOWS_ROUTES] != false }

    suspend fun setMapShowsRoutes(show: Boolean) {
        store.edit { it[KEY_MAP_SHOWS_ROUTES] = show }
    }

    /** Which pins the map shows: everything until a filter is picked. */
    val mapPinFilter: Flow<MapPinFilter> = store.data.map { prefs -> MapPinFilter.parse(prefs[KEY_MAP_PIN_FILTER]) }

    suspend fun setMapPinFilter(filter: MapPinFilter) {
        store.edit { it[KEY_MAP_PIN_FILTER] = filter.name }
    }

    fun sortMode(scope: SortScope): Flow<SortMode> = store.data.map { prefs ->
        scope.parse(prefs[sortModeKey(scope)])
    }

    suspend fun setSortMode(scope: SortScope, mode: SortMode) {
        store.edit { it[sortModeKey(scope)] = mode.name }
    }

    suspend fun setCurrentUserId(userId: String) {
        store.edit { it[KEY_CURRENT_USER_ID] = userId }
    }

    suspend fun clearCurrentUserId() {
        store.edit { it.remove(KEY_CURRENT_USER_ID) }
    }

    suspend fun setBackendOverride(url: String, secret: String) {
        store.edit { prefs ->
            prefs[KEY_BACKEND_URL] = url.trim()
            prefs[KEY_BACKEND_SECRET] = secret.trim()
        }
    }

    /** A random name for this phone, made the first time it is asked for, to tell phones apart in usage. */
    suspend fun deviceId(): String =
        store.edit { prefs ->
            if (prefs[KEY_DEVICE_ID].isNullOrBlank()) prefs[KEY_DEVICE_ID] = UUID.randomUUID().toString()
        }[KEY_DEVICE_ID].orEmpty()

    /** What this phone has asked Google for and not yet reported. */
    suspend fun usageCounts(): Map<UsageKey, Int> = UsageCounts.parse(store.data.first()[KEY_USAGE_COUNTS])

    suspend fun countUsage(key: UsageKey) = editUsage { UsageCounts.plusOne(it, key) }

    suspend fun clearUsage(sent: Map<UsageKey, Int>) = editUsage { UsageCounts.minus(it, sent) }

    private suspend fun editUsage(change: (Map<UsageKey, Int>) -> Map<UsageKey, Int>) {
        store.edit { it[KEY_USAGE_COUNTS] = UsageCounts.format(change(UsageCounts.parse(it[KEY_USAGE_COUNTS]))) }
    }

    override suspend fun recordSyncSuccess(at: Long) {
        store.edit { prefs ->
            prefs[KEY_LAST_SYNC_AT] = at
            prefs.remove(KEY_LAST_SYNC_ERROR)
        }
    }

    override suspend fun recordSyncError(message: String) {
        store.edit { it[KEY_LAST_SYNC_ERROR] = message }
    }

    private companion object {
        fun sortModeKey(scope: SortScope) = stringPreferencesKey("sort_mode_${scope.prefKey}")

        val KEY_CURRENT_USER_ID = stringPreferencesKey("current_user_id")
        val KEY_THEME_MODE = stringPreferencesKey("theme_mode")
        val KEY_MAP_VIEW = stringPreferencesKey("map_view")
        val KEY_MAP_SHOWS_ROUTES = booleanPreferencesKey("map_shows_routes")
        val KEY_MAP_PIN_FILTER = stringPreferencesKey("map_pin_filter")
        // Renamed when the search learns something new, so the automatic pictures get one more look.
        val KEY_SPOT_PICTURE_RECHECK = booleanPreferencesKey("spot_picture_recheck_near_and_website")
        val KEY_PLACE_PICTURE_RETRY = booleanPreferencesKey("place_picture_retry_page_banner")
        val KEY_BACKEND_URL = stringPreferencesKey("backend_url")
        val KEY_BACKEND_SECRET = stringPreferencesKey("backend_secret")
        val KEY_LAST_SYNC_AT = longPreferencesKey("last_sync_at")
        val KEY_LAST_SYNC_ERROR = stringPreferencesKey("last_sync_error")
        val KEY_DEVICE_ID = stringPreferencesKey("device_id")
        val KEY_USAGE_COUNTS = stringPreferencesKey("usage_counts")
    }
}
