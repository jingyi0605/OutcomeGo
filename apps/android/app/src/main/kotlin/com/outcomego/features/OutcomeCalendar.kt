package com.outcomego.features

import com.outcomego.mobile.core.OutcomeGoRequestException
import kotlinx.serialization.Serializable
import java.net.URLEncoder
import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.temporal.TemporalAdjusters

enum class CalendarViewMode { Month, Week, Day }

/** Default schedule kinds matching desktop `defaultCalendarKinds`. */
val DEFAULT_CALENDAR_KINDS: List<String> = listOf(
    "goal_due",
    "human_task",
    "work_item",
    "group_task",
    "todo",
    "follow_up",
    "scheduled_once",
)

/** All filterable item kinds exposed in the calendar filter panel. */
val FILTERABLE_CALENDAR_KINDS: List<String> = DEFAULT_CALENDAR_KINDS + listOf("routine_run", "note")

/** Kinds an older server may reject with 400 `invalid_request`; retried without them just like desktop. */
private val CALENDAR_FALLBACK_KINDS: List<String> = listOf("group_task", "scheduled_once")

private val DONE_CALENDAR_STATES: Set<String> = setOf("completed", "accepted", "cancelled", "skipped")

@Serializable
data class ScheduleItemLink(
    val type: String = "",
    val id: String = "",
)

@Serializable
data class ScheduleTimeItem(
    val id: String,
    val kind: String = "",
    val title: String = "",
    /** ISO-8601 UTC instant for timed items, or YYYY-MM-DD in the owner's zone for all-day items. */
    val start: String? = null,
    val end: String? = null,
    val allDay: Boolean = false,
    val timeBasis: String = "scheduled",
    val state: String = "",
    val overdue: Boolean = false,
    val owner: String = "me",
    val botId: String? = null,
    val outcomeId: String? = null,
    /** The to-do a request follow-up works on; views nest the follow-up under it. */
    val relatedOutcomeId: String? = null,
    val link: ScheduleItemLink = ScheduleItemLink(),
    val editable: Boolean = false,
    val updatedAt: String = "",
) {
    val isDone: Boolean get() = state in DONE_CALENDAR_STATES
}

@Serializable
data class ScheduleResponse(
    val items: List<ScheduleTimeItem> = emptyList(),
    val truncated: Boolean = false,
)

data class CalendarDayEntry(
    val item: ScheduleTimeItem,
    /** Request follow-ups nested under this to-do on the same day. */
    val followUps: List<ScheduleTimeItem> = emptyList(),
)

/** Returns the Monday-first grid days for Month/Week views, or `[anchor]` for Day view. */
fun calendarDays(anchor: LocalDate, view: CalendarViewMode): List<LocalDate> = when (view) {
    CalendarViewMode.Day -> listOf(anchor)
    CalendarViewMode.Week -> {
        val monday = anchor.with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY))
        List(7) { monday.plusDays(it.toLong()) }
    }
    CalendarViewMode.Month -> {
        val firstOfMonth = anchor.withDayOfMonth(1)
        val firstWeekdayOffset = firstOfMonth.dayOfWeek.value - 1 // Monday = 0 .. Sunday = 6
        val totalCells = ((firstWeekdayOffset + anchor.lengthOfMonth() + 6) / 7) * 7
        val gridStart = firstOfMonth.minusDays(firstWeekdayOffset.toLong())
        List(totalCells) { gridStart.plusDays(it.toLong()) }
    }
}

/** Moves the anchor date backward or forward by one period in the active view. */
fun moveCalendarPeriod(anchor: LocalDate, view: CalendarViewMode, delta: Int): LocalDate = when (view) {
    CalendarViewMode.Day -> anchor.plusDays(delta.toLong())
    CalendarViewMode.Week -> anchor.plusWeeks(delta.toLong())
    CalendarViewMode.Month -> anchor.withDayOfMonth(1).plusMonths(delta.toLong())
}

/** Computes the half-open UTC query window `[from, to)` covering all days shown in the view. */
fun calendarQueryRange(anchor: LocalDate, view: CalendarViewMode, zone: ZoneId): Pair<Instant, Instant> {
    val days = calendarDays(anchor, view)
    val from = days.first().atStartOfDay(zone).toInstant()
    val to = days.last().plusDays(1).atStartOfDay(zone).toInstant()
    return from to to
}

/** Resolves which local calendar day an item appears on, matching desktop `itemsByDay`. */
fun scheduleItemDate(item: ScheduleTimeItem, zone: ZoneId): LocalDate? {
    val raw = if (item.allDay) item.end ?: item.start else item.start ?: item.end
    if (raw.isNullOrBlank()) return null
    return if (item.allDay) {
        runCatching { LocalDate.parse(raw.take(10)) }.getOrNull()
    } else {
        runCatching { Instant.parse(raw).atZone(zone).toLocalDate() }.getOrNull()
    }
}

/** Groups items by local date and sorts each day's items chronologically. */
fun groupScheduleItemsByDay(
    items: List<ScheduleTimeItem>,
    zone: ZoneId,
): Map<LocalDate, List<ScheduleTimeItem>> {
    val grouped = linkedMapOf<LocalDate, MutableList<ScheduleTimeItem>>()
    for (item in items) {
        val date = scheduleItemDate(item, zone) ?: continue
        grouped.getOrPut(date) { mutableListOf() }.add(item)
    }
    grouped.values.forEach { dayItems ->
        dayItems.sortWith(compareBy<ScheduleTimeItem> { it.start ?: it.end ?: "" }.thenBy { it.id })
    }
    return grouped
}

/**
 * Lists a request follow-up under the same day's to-do it works on, so one matter reads as one entry.
 * Mirrors desktop `nestFollowUps`.
 */
fun nestCalendarFollowUps(items: List<ScheduleTimeItem>): List<CalendarDayEntry> {
    val followUpsByTodo = linkedMapOf<String, MutableList<ScheduleTimeItem>>()
    for (item in items) {
        if (item.kind == "todo" && !item.outcomeId.isNullOrBlank() && item.outcomeId !in followUpsByTodo) {
            followUpsByTodo[item.outcomeId] = mutableListOf()
        }
    }
    val placed = hashSetOf<String>()
    val heads = mutableListOf<Pair<ScheduleTimeItem, String?>>()
    for (item in items) {
        val siblings = item.relatedOutcomeId?.let { followUpsByTodo[it] }
        if (siblings != null) {
            siblings += item
            continue
        }
        val todoKey = if (item.kind == "todo" && !item.outcomeId.isNullOrBlank() && placed.add(item.outcomeId)) {
            item.outcomeId
        } else {
            null
        }
        heads += item to todoKey
    }
    return heads.map { (item, todoKey) ->
        CalendarDayEntry(
            item = item,
            followUps = todoKey?.let { followUpsByTodo[it].orEmpty().toList() }.orEmpty(),
        )
    }
}

/** Splits nested day entries into `(allDayAndDeadlines, timed)`. */
fun partitionCalendarDayEntries(entries: List<CalendarDayEntry>): Pair<List<CalendarDayEntry>, List<CalendarDayEntry>> =
    entries.partition { it.item.allDay }

/** Index within [timedEntries] where the "Now" divider should appear on today's schedule, or -1 if not today / empty. */
fun nowDividerIndex(timedEntries: List<CalendarDayEntry>, isToday: Boolean, now: Instant): Int {
    if (!isToday || timedEntries.isEmpty()) return -1
    val index = timedEntries.indexOfFirst { entry ->
        val raw = entry.item.start ?: entry.item.end ?: return@indexOfFirst false
        val instant = runCatching { Instant.parse(raw) }.getOrNull() ?: return@indexOfFirst false
        !instant.isBefore(now)
    }
    return if (index == -1) timedEntries.size else index
}

/** Encodes a `GET /api/schedule` query path. */
internal fun scheduleQueryPath(
    from: Instant,
    to: Instant,
    kinds: List<String> = DEFAULT_CALENDAR_KINDS,
    botId: String? = null,
    mine: Boolean = false,
): String {
    val params = mutableListOf<String>()
    params += "from=${encodeScheduleQuery(from.toString())}"
    params += "to=${encodeScheduleQuery(to.toString())}"
    val cleanKinds = kinds.map { it.trim() }.filter { it.isNotEmpty() }.distinct()
    if (cleanKinds.isNotEmpty()) {
        params += "kinds=${encodeScheduleQuery(cleanKinds.joinToString(","))}"
    }
    botId?.trim()?.takeIf { it.isNotEmpty() }?.let { params += "botId=${encodeScheduleQuery(it)}" }
    if (mine) params += "mine=true"
    return "/api/schedule?${params.joinToString("&")}"
}

private fun encodeScheduleQuery(value: String): String =
    URLEncoder.encode(value, Charsets.UTF_8.name()).replace("+", "%20")

/**
 * Loads the schedule for a window, stripping newer item kinds if an older server rejects them with 400 invalid_request.
 * Returns `Result.success(null)` when the server lacks `/api/schedule` (404).
 */
suspend fun loadScheduleCompat(
    gateway: FeatureGateway,
    from: Instant,
    to: Instant,
    kinds: List<String>,
    botId: String?,
    mine: Boolean,
): Result<ScheduleResponse?> {
    if (kinds.isEmpty()) return Result.success(ScheduleResponse())
    var remainingKinds = kinds.distinct()
    val fallbackQueue = ArrayDeque(CALENDAR_FALLBACK_KINDS)
    while (true) {
        if (remainingKinds.isEmpty()) return Result.success(ScheduleResponse())
        val result = gateway.listSchedule(from = from, to = to, kinds = remainingKinds, botId = botId, mine = mine)
        if (result.isSuccess) return result
        val error = result.exceptionOrNull() as? OutcomeGoRequestException
        val drop = fallbackQueue.firstOrNull { it in remainingKinds }
        if (error != null && error.error.status == 400 && error.error.code == "invalid_request" && drop != null) {
            fallbackQueue.remove(drop)
            remainingKinds = remainingKinds.filterNot { it == drop }
            continue
        }
        return result
    }
}
