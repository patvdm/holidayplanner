package com.pat.app.holidayplanner.ui

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.pat.app.holidayplanner.data.prefs.SessionStore
import com.pat.app.holidayplanner.data.prefs.signInEnabled
import com.pat.app.holidayplanner.data.repo.UserRepository
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn

private const val STOP_TIMEOUT_MS = 5_000L

sealed interface SessionState {
    /** Preferences have not been read yet; showing onboarding now would flash the wrong screen. */
    data object Loading : SessionState
    data object SignedOut : SessionState
    data class SignedIn(val userId: String) : SessionState
}

class SessionViewModel(userRepository: UserRepository, session: SessionStore) : ViewModel() {

    /**
     * With Google sign-in, a name picked in an older version is not enough: without a session the
     * backend answers nothing, so that phone is shown the sign-in screen once.
     */
    val state: StateFlow<SessionState> = combine(userRepository.currentUserId, session.token) { userId, token ->
        val needsSignIn = signInEnabled && token.isBlank()
        if (userId == null || needsSignIn) SessionState.SignedOut else SessionState.SignedIn(userId)
    }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(STOP_TIMEOUT_MS), SessionState.Loading)
}
