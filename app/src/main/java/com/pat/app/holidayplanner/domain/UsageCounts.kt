package com.pat.app.holidayplanner.domain

/** One kind of Google request counted on one day (UTC), such as place suggestions on 2026-11-10. */
data class UsageKey(val day: String, val kind: String)

/**
 * How often this phone asked Google for something, kept until it has been handed to the backend.
 * Stored as text, one `day|kind=count` per line, so it fits in a single preference.
 */
object UsageCounts {
    const val AUTOCOMPLETE = "autocomplete"
    const val DETAILS = "details"
    const val FIND = "find"

    /** Opening hours the phone asked Google for itself, because the backend does not offer them. */
    const val HOURS_DIRECT = "hours_sdk"

    fun parse(text: String?): Map<UsageKey, Int> = text.orEmpty().lineSequence().mapNotNull { line ->
        val count = line.substringAfterLast('=', "").toIntOrNull() ?: return@mapNotNull null
        val key = line.substringBeforeLast('=')
        val day = key.substringBefore('|')
        val kind = key.substringAfter('|', "")
        if (day.isEmpty() || kind.isEmpty() || count <= 0) null else UsageKey(day, kind) to count
    }.toMap()

    fun format(counts: Map<UsageKey, Int>): String =
        counts.entries.joinToString("\n") { (key, count) -> "${key.day}|${key.kind}=$count" }

    fun plusOne(counts: Map<UsageKey, Int>, key: UsageKey): Map<UsageKey, Int> =
        counts + (key to (counts[key] ?: 0) + 1)

    /** What is left once [sent] has reached the backend; anything counted meanwhile stays. */
    fun minus(counts: Map<UsageKey, Int>, sent: Map<UsageKey, Int>): Map<UsageKey, Int> =
        counts.mapValues { (key, count) -> count - (sent[key] ?: 0) }.filterValues { it > 0 }
}
