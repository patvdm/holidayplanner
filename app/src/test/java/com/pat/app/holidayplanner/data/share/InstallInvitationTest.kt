package com.pat.app.holidayplanner.data.share

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class InstallInvitationTest {

    @Test
    fun theCodeComesOutOfWhatPlayHandsBack() {
        assertEquals("AB12CD34", invitationCode("join=AB12CD34"))
        assertEquals("AB12CD34", invitationCode("utm_source=google-play&join=ab12-cd34"))
        assertEquals("AB12CD34", invitationCode("join=ab12%2Dcd34&utm_medium=invite"))
    }

    @Test
    fun anOrdinaryInstallHasNone() {
        assertNull(invitationCode(""))
        assertNull(invitationCode("utm_source=google-play&utm_medium=organic"))
        assertNull(invitationCode("join="))
    }
}
