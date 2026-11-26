package com.pat.app.holidayplanner.ui.settings

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class AppLinkTest {

    @Test
    fun `the app's own page sits beside the backend's api`() {
        assertEquals("https://hp.example.dev/get", appLink("https://hp.example.dev/api"))
        assertEquals("https://hp.example.dev/get", appLink(" https://hp.example.dev/api/ "))
    }

    @Test
    fun `no backend, or an old sheet address, has no link to give`() {
        assertNull(appLink(""))
        assertNull(appLink("http://localhost:8787/api"))
    }
}
