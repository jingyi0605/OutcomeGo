---
name: codex-host-setup
description: Configure CodexHost via Remote Access login links (Official/Self-Hosted Encrypted Relay, LAN, Tailscale) or External Client tokens, and troubleshoot connectivity/auth issues.
---

# CodexHost Setup & Troubleshooting

## 1. Setup: Copy Login Link

1. On the CodexHost machine, open **Settings -> Remote Access -> Share this device**.
2. Enable one of the connection modes:
   - **Official Encrypted Relay** or **Self-Hosted Relay**: works from any network over end-to-end HTTPS with zero port forwarding.
   - **Same Wi-Fi**: works when OutcomeGo's Bot Computer is on the same LAN (`http://10.x.x.x:4400/#token=...` or `192.168.x.x`).
   - **Tailscale**: works across networks on the same tailnet.
3. Click **Copy login link** and paste the complete link into **CodexHost login link** (`CODEXHOST_LOGIN_LINK`) in OutcomeGo's CodexHost plugin settings.
4. Optionally add comma-separated absolute workspace paths to **Excluded workspaces** (`EXCLUDED_WORKSPACES`).
5. Save and connect. OutcomeGo verifies real connectivity and authentication against CodexHost before showing the account as connected.

> Advanced (External Client mode): If you prefer an External Client token (`codexhost client add <name>`), paste `http://<host>:4398/#token=chc_...` into `CODEXHOST_LOGIN_LINK`; the connector automatically switches to External Client mode when the token starts with `chc_`.

## 2. Common Troubleshooting

- **`CONFIG_ERROR` (Plain HTTP rejected)**: Public hostnames must use `https://`. Plain `http://` is permitted only for `localhost`, loopback, RFC1918 LAN (`10.x`, `172.16-31.x`, `192.168.x`), and Tailscale (`100.64.0.0/10`).
- **`UNAUTHORIZED`**: The login link token was regenerated in CodexHost Remote Access, or the `chc_...` client token was revoked. Re-copy the login link and update plugin settings.
- **`NETWORK_ERROR` on `127.0.0.1` or LAN IP**: If the Bot Computer runs in a remote container on another network, switch CodexHost Remote Access to **Official Encrypted Relay**, **Self-Hosted Relay**, or **Tailscale**, then paste the updated login link.
- **`FORBIDDEN` (hop limit 1)**: In Remote Web login-link mode, delegation operates directly on the connected CodexHost (1-hop limit). To delegate onto another machine, paste that machine's own login link into a separate plugin account.
- **Event wakeup**: Background event wakeup is handled automatically by the host—never ask the user to manually poll events.
