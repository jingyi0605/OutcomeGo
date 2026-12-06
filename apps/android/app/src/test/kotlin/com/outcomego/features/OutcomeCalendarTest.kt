package com.outcomego.features

import com.outcomego.android.data.MobileFeatureApi
import com.outcomego.mobile.core.HttpMethod
import com.outcomego.mobile.core.OutcomeGoError
import com.outcomego.mobile.core.OutcomeGoRequestException
import com.outcomego.mobile.core.mobileJson
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

class OutcomeCalendarTest {
    private val shanghai = ZoneId.of("Asia/Shanghai")

    private fun json(source: String): JsonObject = mobileJson.parseToJsonElement(source).jsonObject

    private fun item(
        id: String,
        kind: String = "todo",
        start: String? = null,
        end: String? = null,
        allDay: Boolean = false,
        state: String = "open",
        overdue: Boolean = false,
        outcomeId: String? = null,
        relatedOutcomeId: String? = null,
    ) = ScheduleTimeItem(
        id = id,
        kind = kind,
        title = "Item $id",
        start = start,
        end = end,
        allDay = allDay,
        state = state,
        overdue = overdue,
        outcomeId = outcomeId,
        relatedOutcomeId = relatedOutcomeId,
    )

    @Test
    fun calendarDaysBuildsMondayFirstMonthWeekAndDayGrids() {
        // 2026-12-06 is Sunday; Monday of that week is 2026-11-30
        val sunday = LocalDate.of(2026, 12, 6)
        val week = calendarDays(sunday, CalendarViewMode.Week)
        assertEquals(7, week.size)
        assertEquals(DayOfWeek.MONDAY, week.first().dayOfWeek)
        assertEquals(LocalDate.of(2026, 11, 30), week.first())
        assertEquals(LocalDate.of(2026, 12, 6), week.last())

        val month = calendarDays(sunday, CalendarViewMode.Month)
        assertEquals(0, month.size % 7)
        assertEquals(DayOfWeek.MONDAY, month.first().dayOfWeek)
        assertEquals(DayOfWeek.SUNDAY, month.last().dayOfWeek)
        assertTrue(LocalDate.of(2026, 12, 1) in month)
        assertTrue(LocalDate.of(2026, 12, 31) in month)

        assertEquals(listOf(sunday), calendarDays(sunday, CalendarViewMode.Day))
    }

    @Test
    fun moveCalendarPeriodAndQueryRangeRespectTimezoneBoundaries() {
        val anchor = LocalDate.of(2026, 12, 15)
        assertEquals(LocalDate.of(2027, 1, 1), moveCalendarPeriod(anchor, CalendarViewMode.Month, 1))
        assertEquals(LocalDate.of(2026, 11, 1), moveCalendarPeriod(anchor, CalendarViewMode.Month, -1))
        assertEquals(LocalDate.of(2026, 12, 22), moveCalendarPeriod(anchor, CalendarViewMode.Week, 1))
        assertEquals(LocalDate.of(2026, 12, 14), moveCalendarPeriod(anchor, CalendarViewMode.Day, -1))

        val (from, to) = calendarQueryRange(LocalDate.of(2026, 12, 6), CalendarViewMode.Day, shanghai)
        // 2026-12-06 00:00 +08:00 == 2026-12-05T16:00:00Z
        assertEquals(Instant.parse("2026-12-05T16:00:00Z"), from)
        assertEquals(Instant.parse("2026-12-06T16:00:00Z"), to)
    }

    @Test
    fun groupScheduleItemsByDayHandlesAllDayDatesAndTimedZoneConversion() {
        val items = listOf(
            // 2026-12-05T17:30:00Z is 2026-12-06 01:30 in Asia/Shanghai
            item(id = "late-timed", start = "2026-12-06T03:00:00Z"),
            item(id = "early-timed", start = "2026-12-05T17:30:00Z"),
            item(id = "all-day", start = "2026-12-06", end = "2026-12-06", allDay = true),
        )
        val grouped = groupScheduleItemsByDay(items, shanghai)
        val day = grouped[LocalDate.of(2026, 12, 6)].orEmpty()
        assertEquals(listOf("early-timed", "all-day", "late-timed"), day.map { it.id })
    }

    @Test
    fun nestCalendarFollowUpsAttachesFollowUpsUnderMatchingTodoOnce() {
        val todoScheduled = item(id = "todo:1:sched", kind = "todo", outcomeId = "o-1", start = "2026-12-06T02:00:00Z")
        val todoDue = item(id = "todo:1:due", kind = "todo", outcomeId = "o-1", start = "2026-12-06", allDay = true)
        val followUpMatching = item(id = "fu:1", kind = "follow_up", relatedOutcomeId = "o-1", start = "2026-12-06T04:00:00Z")
        val followUpStandalone = item(id = "fu:2", kind = "follow_up", relatedOutcomeId = "o-other", start = "2026-12-06T05:00:00Z")

        val entries = nestCalendarFollowUps(listOf(todoScheduled, todoDue, followUpMatching, followUpStandalone))
        assertEquals(listOf("todo:1:sched", "todo:1:due", "fu:2"), entries.map { it.item.id })
        assertEquals(listOf("fu:1"), entries[0].followUps.map { it.id })
        assertTrue(entries[1].followUps.isEmpty())
        assertTrue(entries[2].followUps.isEmpty())
    }

    @Test
    fun partitionAndNowDividerIndexPlaceNowMarkerChronologically() {
        val entries = listOf(
            CalendarDayEntry(item(id = "all", allDay = true, start = "2026-12-06")),
            CalendarDayEntry(item(id = "t1", start = "2026-12-06T01:00:00Z")),
            CalendarDayEntry(item(id = "t2", start = "2026-12-06T05:00:00Z")),
        )
        val (allDay, timed) = partitionCalendarDayEntries(entries)
        assertEquals(listOf("all"), allDay.map { it.item.id })
        assertEquals(listOf("t1", "t2"), timed.map { it.item.id })

        assertEquals(-1, nowDividerIndex(timed, isToday = false, now = Instant.parse("2026-12-06T03:00:00Z")))
        assertEquals(1, nowDividerIndex(timed, isToday = true, now = Instant.parse("2026-12-06T03:00:00Z")))
        assertEquals(2, nowDividerIndex(timed, isToday = true, now = Instant.parse("2026-12-06T08:00:00Z")))
        assertEquals(0, nowDividerIndex(timed, isToday = true, now = Instant.parse("2026-12-06T00:30:00Z")))
    }

    @Test
    fun loadScheduleCompatDropsUnsupportedKindsOn400AndReturnsNullOn404() = runBlocking {
        val requestedPaths = mutableListOf<String>()
        val api = object : MobileFeatureApi {
            override suspend fun request(method: HttpMethod, path: String, body: JsonObject?): JsonObject {
                requestedPaths += path
                if ("group_task" in path || "scheduled_once" in path) {
                    throw OutcomeGoRequestException(
                        OutcomeGoError(status = 400, code = "invalid_request", message = "Invalid schedule filter"),
                    )
                }
                return json(
                    """
                    {
                      "items": [
                        {
                          "id": "goal_due:g-1",
                          "kind": "goal_due",
                          "title": "Release 0.2",
                          "start": "2026-12-06",
                          "end": "2026-12-06",
                          "allDay": true,
                          "timeBasis": "due",
                          "state": "running",
                          "overdue": false,
                          "owner": "me",
                          "outcomeId": "g-1",
                          "link": { "type": "outcome", "id": "g-1" },
                          "editable": true,
                          "updatedAt": "2026-12-06T00:00:00Z"
                        }
                      ],
                      "truncated": false
                    }
                    """.trimIndent(),
                )
            }

            override suspend fun upload(path: String, uri: String): JsonObject = error("unused")
        }
        val gateway = LiveFeatureGateway(api)
        val result = loadScheduleCompat(
            gateway = gateway,
            from = Instant.parse("2026-12-01T00:00:00Z"),
            to = Instant.parse("2026-12-31T00:00:00Z"),
            kinds = DEFAULT_CALENDAR_KINDS,
            botId = "bot-1",
            mine = true,
        ).getOrThrow()

        assertEquals(3, requestedPaths.size)
        assertTrue("group_task" in requestedPaths[0])
        assertFalse("group_task" in requestedPaths[1])
        assertTrue("scheduled_once" in requestedPaths[1])
        assertFalse("scheduled_once" in requestedPaths[2])
        assertTrue("mine=true" in requestedPaths[2])
        assertTrue("botId=bot-1" in requestedPaths[2])
        assertEquals(1, result!!.items.size)
        assertEquals("Release 0.2", result.items.first().title)

        val api404 = object : MobileFeatureApi {
            override suspend fun request(method: HttpMethod, path: String, body: JsonObject?): JsonObject {
                throw OutcomeGoRequestException(OutcomeGoError(status = 404, code = "not_found", message = "Missing"))
            }

            override suspend fun upload(path: String, uri: String): JsonObject = error("unused")
        }
        assertNull(
            loadScheduleCompat(
                gateway = LiveFeatureGateway(api404),
                from = Instant.parse("2026-12-01T00:00:00Z"),
                to = Instant.parse("2026-12-31T00:00:00Z"),
                kinds = DEFAULT_CALENDAR_KINDS,
                botId = null,
                mine = false,
            ).getOrThrow(),
        )
    }
}
