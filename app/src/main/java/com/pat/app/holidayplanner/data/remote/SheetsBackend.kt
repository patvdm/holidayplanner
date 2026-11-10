package com.pat.app.holidayplanner.data.remote

/** Rows keyed by sheet tab name, with every cell as a string. */
typealias SheetRows = Map<String, List<Map<String, String>>>

/**
 * [circleIds] are the circles the signed-in person is in right now; null from a backend that has
 * no circles, in which case nothing is ever dropped.
 */
data class PullResult(val serverTime: Long, val changes: SheetRows, val circleIds: List<String>? = null)

data class PushResult(
    val serverTime: Long,
    val accepted: Int,
    val skipped: List<String>,
    val errors: List<PushError> = emptyList(),
)

/**
 * A row, or a whole tab, the sheet refused to write. [id] is blank when the whole tab was refused,
 * for instance because the sheet has no tab of that name yet.
 */
data class PushError(val table: String, val id: String, val error: String) {
    fun covers(sheetName: String, rowId: String): Boolean = table == sheetName && (id.isEmpty() || id == rowId)
}

/**
 * What sync needs from the backend. [SheetsApi] is the real implementation; tests supply a fake.
 * Every call returns a [Result] rather than throwing, because a failed sync is a normal state.
 */
interface SheetsBackend {

    /** Returns the server clock in epoch millis. */
    suspend fun ping(): Result<Long>

    /** Every row whose server-side `syncedAt` is at or after [since]. */
    suspend fun pull(since: Long): Result<PullResult>

    suspend fun push(rows: SheetRows): Result<PushResult>
}
