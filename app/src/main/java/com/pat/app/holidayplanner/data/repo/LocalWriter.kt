package com.pat.app.holidayplanner.data.repo

import com.pat.app.holidayplanner.data.local.dao.CircleDao
import com.pat.app.holidayplanner.data.prefs.AppPreferences
import com.pat.app.holidayplanner.data.prefs.SessionStore
import com.pat.app.holidayplanner.data.sync.SyncScheduler
import com.pat.app.holidayplanner.domain.AppClock
import kotlinx.coroutines.flow.first

/** The time and author of one local write, and the circle a row made by it goes into. */
data class Stamp(val now: Long, val userId: String, val circleId: String = "")

/**
 * Every local write is stamped with the current time and user and marked dirty, then asks for a
 * debounced sync. Repositories share this instead of each holding a clock, the preferences and the
 * scheduler.
 */
class LocalWriter(
    private val prefs: AppPreferences,
    private val clock: AppClock,
    private val scheduler: SyncScheduler,
    private val session: SessionStore,
    private val circles: CircleDao,
) {

    /**
     * [userId] is only passed when the row is the current user's own first row, which is written
     * before the user is stored in preferences.
     */
    suspend fun stamp(userId: String? = null): Stamp =
        Stamp(clock.now(), userId ?: prefs.currentUserId.first().orEmpty(), circleForNew())

    /** Where a new row goes: the circle picked in the share sheet while it is open, else the app's. */
    private suspend fun circleForNew(): String = session.sharingTo.value ?: session.activeCircleId.first()

    /**
     * A stamp for a row made under another: it goes into that one's circle, so a spot added to a
     * city lands beside the city whichever circle is selected. [parentCircle] looks the parent up.
     */
    suspend fun stampUnder(parentCircle: suspend CircleDao.() -> String?): Stamp {
        val stamp = stamp()
        val inherited = circles.parentCircle()?.takeIf(String::isNotBlank)
        return if (inherited == null) stamp else stamp.copy(circleId = inherited)
    }

    /**
     * The one circle the lists are narrowed to, or blank while they show every circle. While the
     * share sheet is open it is the circle picked there, so a shared place finds its country there.
     */
    suspend fun shownCircle(): String = session.sharingTo.value ?: session.viewCircleId.first()

    fun requestSync() = scheduler.syncAfterLocalWrite()
}
