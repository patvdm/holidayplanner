package com.pat.app.holidayplanner.ui.explore

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.pat.app.holidayplanner.data.local.CountryRow
import com.pat.app.holidayplanner.data.repo.CircleRepository
import com.pat.app.holidayplanner.data.repo.CountryRepository
import com.pat.app.holidayplanner.data.repo.DeleteImpact
import com.pat.app.holidayplanner.data.prefs.AppPreferences
import com.pat.app.holidayplanner.domain.PictureOrigin
import com.pat.app.holidayplanner.domain.Priority
import com.pat.app.holidayplanner.domain.SortMode
import com.pat.app.holidayplanner.domain.SortScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch

private const val STOP_TIMEOUT_MS = 5_000L

/** A delete waiting for confirmation, with what it would take with it. */
data class PendingDelete(val id: String, val name: String, val impact: DeleteImpact)

data class CountriesUiState(
    val rows: List<CountryRow> = emptyList(),
    val pendingDelete: PendingDelete? = null,
    /**
     * Circle names by id, filled only while every circle shows together: the same country can then
     * be listed once per circle, and the name says which is which.
     */
    val circleNames: Map<String, String> = emptyMap(),
    val sortMode: SortMode = SortMode.MANUAL,
) {
    /** Dragging only means something in the custom order. */
    val canReorder: Boolean get() = sortMode == SortMode.MANUAL
}

/**
 * The country list. In the custom order: high priority first, then the rest, each in the order it
 * was dragged into; a new country goes to the top of its group, and starring one moves it to the
 * top of the other. Or simply A to Z.
 */
class CountriesViewModel(
    private val repository: CountryRepository,
    circles: CircleRepository,
    private val prefs: AppPreferences,
) : ViewModel() {

    private val pendingDelete = MutableStateFlow<PendingDelete?>(null)

    val uiState: StateFlow<CountriesUiState> = combine(
        repository.observeRows(),
        pendingDelete,
        circles.shown,
        circles.circles,
        prefs.sortMode(SortScope.COUNTRIES),
    ) { rows, pending, shown, all, mode ->
        CountriesUiState(
            circleNames = if (shown.isEmpty() && all.size > 1) all.associate { it.id to it.name } else emptyMap(),
            rows = rows.filter { shown.isEmpty() || it.country.meta.circleId == shown }.sortedCountries(mode),
            pendingDelete = pending,
            sortMode = mode,
        )
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(STOP_TIMEOUT_MS), CountriesUiState())

    fun setSortMode(mode: SortMode) {
        viewModelScope.launch { prefs.setSortMode(SortScope.COUNTRIES, mode) }
    }

    fun setPriority(id: String, priority: Priority) {
        viewModelScope.launch { repository.setPriority(id, priority) }
    }

    /** A picture chosen or pasted; blank lets the automatic search have another go. */
    fun setPicture(id: String, url: String) {
        viewModelScope.launch { repository.setPicture(id, url, PictureOrigin.CHOSEN) }
    }

    fun rename(id: String, name: String) {
        viewModelScope.launch { repository.rename(id, name) }
    }

    fun move(id: String, previousKey: String?, nextKey: String?) {
        viewModelScope.launch { repository.move(id, previousKey, nextKey) }
    }

    fun requestDelete(id: String, name: String) {
        viewModelScope.launch {
            pendingDelete.value = PendingDelete(id, name, repository.deleteImpact(id))
        }
    }

    fun cancelDelete() {
        pendingDelete.value = null
    }

    fun confirmDelete() {
        val target = pendingDelete.value ?: return
        pendingDelete.value = null
        viewModelScope.launch { repository.delete(target.id) }
    }
}
