---
name: home-assistant-device-control
description: >
  Workflow for discovering Home Assistant entities, controlling devices safely with
  asynchronous state confirmation, handling camera snapshots, and respecting access
  profile and high-risk domain boundaries.
---

# Home Assistant Device Control Workflow

Use this workflow whenever a user asks to inspect, control, or troubleshoot smart-home devices in Home Assistant.

## 1. Discover Before Acting

Never guess entity IDs. Follow this sequence:

1. Call `ha_search_entities` with a targeted `query`, `domain`, or `area` (or call `ha_list_topology` first to learn area names).
2. Inspect exact state and supported attributes with `ha_get_states` before calling services that depend on attributes (e.g. climate `hvac_modes`, light `supported_color_modes`, cover `current_position`).
3. If unsure about service parameter names, call `ha_list_services` for that domain.

## 2. Control Devices with Async Confirmation

Home Assistant services return immediately while physical Zigbee/Wi-Fi/Matter/IR devices often take 1–10 seconds to report their updated state.

- Prefer `ha_control_device` for entity control (lights, switches, climate, covers, media players, fans).
- Set `confirmWaitSeconds` (for example `5` for fast Wi-Fi/Zigbee switches, `10` for HVAC/curtains) when the user expects confirmation that the device actually changed state.
- If `confirmed` is `false` after waiting, report both `beforeStates` and `afterStates` clearly rather than claiming success, and suggest checking device connectivity or `ha_get_error_log`.
- Use `ha_call_service` for area/device-targeted services, notifications (`notify.*`), or response-returning services (`returnResponse: true`, such as `weather.get_forecasts`).

## 3. Respect Access Profiles & High-Risk Domain Guards

The connector enforces `HA_ACCESS_PROFILE` (`read_only` < `device_control` < `admin`):

- In `read_only` mode, write/control tools are hidden and blocked.
- In `device_control` mode, system/admin service domains (`homeassistant.restart`, `hassio.*`, `backup.*`, `shell_command.*`, etc.) are blocked.
- High-risk domains (`lock`, `alarm_control_panel`, `siren`) are **blocked by default** even in `admin` mode unless the user explicitly adds them to `HA_ALLOWED_HIGH_RISK_DOMAINS`.
- If a tool returns `[POLICY_DENIED]`, explain which account setting needs to be updated and never attempt to work around the policy via indirect services or automations without explicit user consent.

## 4. Safe Configuration Changes (`admin` Profile)

Before modifying any automation, script, scene, or Lovelace dashboard:

1. Read the current configuration with `ha_get_config_item` or `ha_get_dashboard`.
2. Summarize the intended diff for the user when making non-trivial edits.
3. Every `ha_save_*` tool returns `previousConfig` as a pre-write snapshot; keep it handy to roll back immediately if the user wants to revert.
4. For diagnostics on HA 2026+, use `ha_get_error_log` (which queries `system_log/list` over WebSocket automatically) and `ha_get_traces`.

## 5. Camera Snapshots

Use `ha_get_camera_snapshot` with a valid `camera.*` entity ID. The tool returns an image content block directly so you can inspect the scene and describe what you see.
