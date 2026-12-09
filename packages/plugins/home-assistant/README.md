# Home Assistant Plugin

OutcomeGo first-party packaged TypeScript stdio MCP connector for **Home Assistant**.

## Highlights

- **Zero HA-side installation**: Connects directly to Home Assistant's native REST (`/api/*`) and WebSocket (`/api/websocket`) APIs using only `HA_BASE_URL` and a Long-Lived Access Token. Works with Home Assistant OS, Container, Supervised, and Core.
- **Scale-ready indexed cache**: Keeps entity states and area/floor/label/device/entity registries indexed in memory and incrementally updated via WebSocket `state_changed`, avoiding large raw `/api/states` dumps on instances with thousands of entities.
- **3-tier Access Profiles & safety guards**:
  - `read_only`: 15 read/diagnostic tools (search, topology, states, history, logbook, statistics, traces, error log, templates, camera snapshots, read-only automation/dashboard inspection).
  - `device_control` (default): Adds `ha_control_device`, `ha_call_service`, and `ha_watch_manage`. High-risk domains (`lock`, `alarm_control_panel`, `siren`) remain blocked unless explicitly added to `HA_ALLOWED_HIGH_RISK_DOMAINS`.
  - `admin`: Adds full CRUD for automations, scripts, scenes, helpers (`input_*`, `timer`, `counter`), areas/floors/labels/registries, and Storage-mode Lovelace dashboards with pre-write rollback snapshots.
- **Real-time Bot wakeups**: Bridges HA WebSocket `state_changed` and `automation_triggered` events into OutcomeGo's native `_host_events_poll` long-poll mechanism with wildcard matching, state filters, and cooldown debouncing.

## Licenses & Attributions

- Connector implementation: OutcomeGo (`packages/plugins/home-assistant/connector/`)
- WebSocket client library: `home-assistant-js-websocket` (Apache-2.0)
- `skills/home-assistant-best-practices/`: MIT License (see `LICENSE`)
- Brand icons: Home Assistant brand assets (see `assets/SOURCES.md`)
