package com.pat.app.holidayplanner.domain

import org.junit.Assert.assertEquals
import org.junit.Test

class UsageCountsTest {

    private val monday = UsageKey("2026-11-09", UsageCounts.AUTOCOMPLETE)
    private val tuesday = UsageKey("2026-11-10", UsageCounts.DETAILS)

    @Test
    fun `counts survive being written and read back`() {
        val counts = mapOf(monday to 12, tuesday to 1)
        assertEquals(counts, UsageCounts.parse(UsageCounts.format(counts)))
    }

    @Test
    fun `nothing stored and rubbish both read as nothing counted`() {
        assertEquals(emptyMap<UsageKey, Int>(), UsageCounts.parse(null))
        val rubbish = "nonsense\n2026-11-09|=3\n|find=2\n2026-11-09|find=x"
        assertEquals(emptyMap<UsageKey, Int>(), UsageCounts.parse(rubbish))
    }

    @Test
    fun `counting adds one to its own day and kind only`() {
        val counts = UsageCounts.plusOne(UsageCounts.plusOne(mapOf(monday to 2), monday), tuesday)
        assertEquals(mapOf(monday to 3, tuesday to 1), counts)
    }

    @Test
    fun `what was sent is taken off and what was counted meanwhile stays`() {
        val left = UsageCounts.minus(mapOf(monday to 5, tuesday to 1), sent = mapOf(monday to 3, tuesday to 1))
        assertEquals(mapOf(monday to 2), left)
    }
}
