package com.pat.app.holidayplanner.data.repo

import com.pat.app.holidayplanner.data.prefs.AppPreferences
import com.pat.app.holidayplanner.data.remote.SheetsApi
import com.pat.app.holidayplanner.data.remote.UsageCounter
import com.pat.app.holidayplanner.domain.UsageKey
import java.time.LocalDate
import java.time.ZoneOffset

/**
 * Keeps count of what this phone asks Google for, and hands the counts to the backend after a
 * sync. Counts only: no search text and no places. A backend that will not take them (the old
 * sheet) leaves them waiting here.
 */
class UsageReporter(
    private val prefs: AppPreferences,
    private val api: SheetsApi,
) : UsageCounter {

    override suspend fun count(kind: String) {
        prefs.countUsage(UsageKey(day = LocalDate.now(ZoneOffset.UTC).toString(), kind = kind))
    }

    suspend fun flush() {
        val counts = prefs.usageCounts()
        if (counts.isEmpty()) return
        api.reportUsage(counts).onSuccess { prefs.clearUsage(counts) }
    }
}
