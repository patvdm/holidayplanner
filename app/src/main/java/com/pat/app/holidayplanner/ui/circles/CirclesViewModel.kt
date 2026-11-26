package com.pat.app.holidayplanner.ui.circles

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.pat.app.holidayplanner.data.repo.CircleRepository
import com.pat.app.holidayplanner.data.repo.Invitation
import com.pat.app.holidayplanner.domain.Circle
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch

private const val STOP_TIMEOUT_MS = 5_000L

data class CirclesUiState(
    val circles: List<Circle> = emptyList(),
    /** Where a new country or trip goes. */
    val activeId: String = "",
    /** The circle the tabs show, blank when they show all of them together. */
    val shownId: String = "",
    val busy: Boolean = false,
    /** Why the last thing asked for did not happen, in the backend's or the network's words. */
    val error: String? = null,
    /** A fresh invitation, waiting to be handed to Android's share sheet. */
    val invitation: Invitation? = null,
) {
    /** "All circles" is only a choice for someone in more than one. */
    val canShowAll: Boolean get() = circles.size > 1

    /** Someone's only circle cannot be left: it is where their own plans live. */
    val canLeave: Boolean get() = circles.size > 1
}

/** Making, renaming, leaving and sharing circles. Everything is asked of the backend, never done locally. */
class CirclesViewModel(private val circles: CircleRepository) : ViewModel() {

    private val busy = MutableStateFlow(false)
    private val error = MutableStateFlow<String?>(null)
    private val invitation = MutableStateFlow<Invitation?>(null)

    val uiState: StateFlow<CirclesUiState> =
        combine(
            circles.circles,
            combine(circles.active, circles.shown, ::Pair),
            busy,
            error,
            invitation,
        ) { all, (active, shown), isBusy, problem, invite ->
            CirclesUiState(
                circles = all,
                activeId = active,
                shownId = shown,
                busy = isBusy,
                error = problem,
                invitation = invite,
            )
        }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(STOP_TIMEOUT_MS), CirclesUiState())

    init {
        // Someone may have joined or left since this phone last heard.
        ask { circles.refresh() }
    }

    fun create(name: String) = ask { circles.create(name) }

    fun rename(circleId: String, name: String) = ask { circles.rename(circleId, name) }

    fun leave(circleId: String) = ask { circles.leave(circleId) }

    fun join(code: String) = ask { circles.join(code) }

    fun invite(circle: Circle) = ask { circles.invite(circle).onSuccess { invitation.value = it } }

    fun use(circleId: String) {
        viewModelScope.launch { circles.show(circleId) }
    }

    fun showAll() {
        viewModelScope.launch { circles.showAll() }
    }

    fun invitationHandled() {
        invitation.value = null
    }

    private fun ask(call: suspend () -> Result<*>) {
        viewModelScope.launch {
            busy.value = true
            error.value = null
            call().onFailure { error.value = it.message ?: it.javaClass.simpleName }
            busy.value = false
        }
    }
}
