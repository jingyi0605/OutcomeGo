---
name: home-assistant-events
description: >
  Guide for streaming real-time Home Assistant WebSocket state changes and automation
  triggers into OutcomeGo Routines so Bots wake up proactively when home devices change.
---

# Home Assistant Real-Time Events & Routine Wakeups

OutcomeGo's Home Assistant plugin maintains a live WebSocket subscription to Home Assistant and delivers matching events to OutcomeGo's native plugin event poller (`_host_events_poll`, long-poll).

## 1. Event Kinds & Resource IDs

Each emitted event has:

| Field | Value |
| --- | --- |
| `plugin` | `"home-assistant"` |
| `kind` | `"ha.state_changed"` or `"ha.automation_triggered"` |
| `resourceId` | The Home Assistant `entity_id` (e.g. `binary_sensor.front_door`, `lock.front_door`, `automation.night_mode`) |
| `occurredAt` | ISO-8601 timestamp of the change |
| `text` | Human-readable summary of the transition (`old_state -> new_state`) |

Pure attribute updates where `old_state.state === new_state.state` are automatically filtered out to prevent noise.

## 2. Two-Step Setup for Proactive Wakeups

To make a Bot react automatically to a Home Assistant device event, configure **both** the watch rule and the OutcomeGo Routine:

### Step A: Ensure a Watch Rule Exists

Either:
- Ask the user to add static rules in account config `HA_WATCH_RULES` (for example `binary_sensor.front_door=on, lock.*=unlocked`), **or**
- Call `ha_watch_manage` with `action: "add"` (requires `device_control` or `admin` profile):

```json
{
  "action": "add",
  "rule": {
    "id": "front-door-open",
    "entityIds": ["binary_sensor.front_door"],
    "toStates": ["on"],
    "cooldownSeconds": 15,
    "label": "Front Door Opened"
  }
}
```

Use `ha_watch_manage` with `action: "list"` to inspect both static (`config`) and runtime (`runtime`) rules, and `action: "remove"` to delete runtime rules.

### Step B: Create an OutcomeGo Plugin Routine

Create a Routine with a plugin trigger matching the `entity_id` in `resourceIds`:

```json
{
  "type": "plugin",
  "plugin": "home-assistant",
  "resourceIds": ["binary_sensor.front_door"],
  "events": ["ha.state_changed"]
}
```

Notes:
- OutcomeGo plugin triggers require `resourceIds` (exact entity IDs that you want to wake this routine).
- Set a sensible `cooldownSeconds` (default `5`, or `15`–`60` for noisy motion/power sensors) to prevent alert storms.
- On connector cold boot or restart, a fresh baseline cursor is established automatically so historical events are never replayed.
