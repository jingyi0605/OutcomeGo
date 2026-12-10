import SwiftUI

/// A created or rotated secret, kept in memory only and cleared as soon as its sheet closes.
private enum CalendarSecret: Identifiable {
  case subscription(CreatedCalendarSubscription)
  case account(CreatedCalendarSyncAccount)
  var id: String {
    switch self {
    case .subscription(let value): "subscription-\(value.id)"
    case .account(let value): "account-\(value.id)"
    }
  }
}

private enum CalendarCreation: String, Identifiable {
  case subscription, account
  var id: String { rawValue }
}

/// Subscriptions and CalDAV sync accounts (specs/004.13 design §3.6). Reached only when the server offers calendars.
struct CalendarSettingsView: View {
  @Environment(AppStore.self) private var store
  @State private var state: CalendarSettingsState?
  @State private var loadFailed = false
  @State private var creating: CalendarCreation?
  @State private var secret: CalendarSecret?
  @State private var busy = false
  @State private var error: String?
  @State private var confirmation: Confirmation?

  private struct Confirmation: Identifiable {
    let id = UUID()
    let message: LocalizedStringKey
    let action: () async -> Void
  }

  var body: some View {
    NativeList {
      if let state {
        Section {
          ForEach(state.subscriptions) { subscription in
            entry(subscription.name, kinds: subscription.kinds,
              rotate: { ask("Rotate this subscription? The old address will stop working.") { await rotateSubscription(subscription) } },
              revoke: { ask("Revoke this subscription?") { await revokeSubscription(subscription) } })
          }
          Button("New subscription") { error = nil; creating = .subscription }
            .accessibilityIdentifier("calendar-new-subscription")
        } header: {
          Text("Read-only subscriptions")
        } footer: {
          Text("Subscribe from Apple Calendar, Google Calendar or Outlook. Changes made there do not come back.")
        }
        if let accounts = state.syncAccounts {
          Section {
            ForEach(accounts) { account in
              VStack(alignment: .leading, spacing: 2) {
                entry(account.name, kinds: account.kinds,
                  rotate: { ask("Rotate this account? The old password will stop working.") { await rotateAccount(account) } },
                  revoke: { ask("Revoke this account? Calendar apps using it will stop syncing.") { await revokeAccount(account) } })
                Toggle("Allow changes from the calendar app", isOn: Binding(
                  get: { account.writable },
                  set: { writable in Task { await setWritable(account, writable) } }))
                  .tint(NativePalette.toggle).disabled(busy)
              }
            }
            Button("New sync account") { error = nil; creating = .account }
              .accessibilityIdentifier("calendar-new-account")
          } header: {
            Text("Sync accounts (CalDAV)")
          } footer: {
            Text("Add OutcomeGo to a calendar app as a CalDAV account. With write-back on, changes made there come back. Google Calendar cannot add CalDAV accounts.")
          }
        }
        if let error {
          Section { Text(error).foregroundStyle(NativePalette.destructive) }
        }
      } else if loadFailed {
        Section {
          Text("Could not load calendar settings.").foregroundStyle(NativePalette.destructive)
          Button("Try again") { Task { await load() } }
        }
      } else {
        Section { ProgressView("Loading…") }
      }
    }
    .navigationTitle("Calendar")
    .navigationBarTitleDisplayMode(.inline)
    .task { await load() }
    .sheet(item: $creating) { kind in
      CalendarCreateSheet(account: kind == .account, busy: busy, error: error) { name, kinds, flag, second in
        await create(kind, name: name, kinds: kinds, flag: flag, second: second)
      }
    }
    .sheet(item: $secret) { shown in
      CalendarSecretSheet(secret: shown) { secret = nil }
    }
    .confirmationDialog(
      Text(confirmation?.message ?? ""), isPresented: Binding(
        get: { confirmation != nil }, set: { if !$0 { confirmation = nil } }),
      titleVisibility: .visible
    ) {
      Button("Confirm", role: .destructive) {
        let action = confirmation?.action
        confirmation = nil
        if let action { Task { await action() } }
      }
    }
  }

  private func entry(_ name: String, kinds: [String], rotate: @escaping () -> Void, revoke: @escaping () -> Void) -> some View {
    VStack(alignment: .leading, spacing: 4) {
      Text(name).font(.body)
      Text(kinds.map(Self.kindLabel).joined(separator: ", ")).font(.footnote).foregroundStyle(NativePalette.muted)
      HStack(spacing: 16) {
        Button("Rotate", action: rotate).disabled(busy)
        Button("Revoke", role: .destructive, action: revoke).disabled(busy)
      }.buttonStyle(.borderless).font(.footnote)
    }
  }

  static func kindLabel(_ kind: String) -> String {
    switch kind {
    case "goal_due": L10n.text("Goal deadlines")
    case "human_task": L10n.text("Human tasks")
    case "work_item": L10n.text("Bot tasks")
    case "todo": L10n.text("To-dos")
    case "follow_up": L10n.text("Follow-ups")
    case "routine_run": L10n.text("Routines")
    case "scheduled_once": L10n.text("Upcoming work")
    default: kind
    }
  }

  private func ask(_ message: LocalizedStringKey, _ action: @escaping () async -> Void) {
    confirmation = Confirmation(message: message, action: action)
  }

  /// Runs one change; on failure the message is kept for the open sheet or the page.
  private func perform(_ work: () async throws -> Void) async {
    guard !busy else { return }
    busy = true
    error = nil
    defer { busy = false }
    do { try await work() } catch {
      if !Task.isCancelled { self.error = error.localizedDescription }
    }
  }

  private func load() async {
    loadFailed = false
    do {
      let loaded = try await CalendarSettings.load { try await store.request($0) }
      state = loaded
    } catch {
      if !Task.isCancelled { loadFailed = true }
    }
  }

  private func create(_ kind: CalendarCreation, name: String, kinds: [String], flag: Bool, second: Bool) async {
    await perform {
      switch kind {
      case .subscription:
        let body = try JSON.encode(NewCalendarSubscription(name: name, kinds: kinds, includeLinks: flag))
        secret = .subscription(try await store.request(CalendarSettings.feedsPath, method: "POST", body: body).decode(CreatedCalendarSubscription.self))
      case .account:
        let body = try JSON.encode(NewCalendarSyncAccount(name: name, kinds: kinds, includeTasks: flag, writable: second))
        secret = .account(try await store.request(CalendarSettings.syncAccountsPath, method: "POST", body: body).decode(CreatedCalendarSyncAccount.self))
      }
      creating = nil
      await load()
    }
  }

  private func rotateSubscription(_ subscription: CalendarSubscription) async {
    await perform {
      let path = CalendarSettings.path(CalendarSettings.feedsPath, subscription.id, "/rotate")
      secret = .subscription(try await store.request(path, method: "POST").decode(CreatedCalendarSubscription.self))
      await load()
    }
  }

  private func revokeSubscription(_ subscription: CalendarSubscription) async {
    await perform {
      _ = try await store.request(CalendarSettings.path(CalendarSettings.feedsPath, subscription.id), method: "DELETE")
      await load()
    }
  }

  private func rotateAccount(_ account: CalendarSyncAccount) async {
    await perform {
      let path = CalendarSettings.path(CalendarSettings.syncAccountsPath, account.id, "/rotate")
      secret = .account(try await store.request(path, method: "POST").decode(CreatedCalendarSyncAccount.self))
      await load()
    }
  }

  private func revokeAccount(_ account: CalendarSyncAccount) async {
    await perform {
      _ = try await store.request(CalendarSettings.path(CalendarSettings.syncAccountsPath, account.id), method: "DELETE")
      await load()
    }
  }

  private func setWritable(_ account: CalendarSyncAccount, _ writable: Bool) async {
    await perform {
      _ = try await store.request(
        CalendarSettings.path(CalendarSettings.syncAccountsPath, account.id), method: "PATCH",
        body: .object(["writable": .bool(writable)]))
      await load()
    }
  }
}

private struct CalendarCreateSheet: View {
  let account: Bool
  let busy: Bool
  let error: String?
  let onCreate: (String, [String], Bool, Bool) async -> Void
  @Environment(\.dismiss) private var dismiss
  @State private var name = ""
  @State private var kinds: Set<String>
  /// Subscription: include links. Account: also publish a task list.
  @State private var flag = false
  @State private var writable = false

  init(account: Bool, busy: Bool, error: String?, onCreate: @escaping (String, [String], Bool, Bool) async -> Void) {
    self.account = account
    self.busy = busy
    self.error = error
    self.onCreate = onCreate
    _kinds = State(initialValue: Set(account ? CalendarSettings.syncKinds : CalendarSettings.subscriptionKinds))
  }

  private var choices: [String] { account ? CalendarSettings.syncKinds : CalendarSettings.subscriptionKinds }

  var body: some View {
    NavigationStack {
      NativeForm {
        Section {
          TextField("Name", text: $name).accessibilityIdentifier("calendar-name")
        }
        Section {
          ForEach(choices, id: \.self) { kind in
            Toggle(CalendarSettingsView.kindLabel(kind), isOn: Binding(
              get: { kinds.contains(kind) },
              set: { if $0 { kinds.insert(kind) } else { kinds.remove(kind) } })).tint(NativePalette.toggle)
          }
        }
        Section {
          if account {
            Toggle("Also publish a task list", isOn: $flag).tint(NativePalette.toggle)
            Toggle("Allow changes from the calendar app", isOn: $writable).tint(NativePalette.toggle)
          } else {
            Toggle("Include OutcomeGo links", isOn: $flag).tint(NativePalette.toggle)
          }
        } footer: {
          if account && writable {
            Text("The calendar app can move and rename your to-dos and upcoming work, move deadlines, create new to-dos, and delete or complete them. Bot tasks only move before they start. Repeating events and invitations are refused.")
          }
        }
        if let error {
          Section { Text(error).foregroundStyle(NativePalette.destructive) }
        }
        Section {
          Button("Create") {
            let chosen = choices.filter { kinds.contains($0) }
            Task { await onCreate(name.trimmingCharacters(in: .whitespacesAndNewlines), chosen, flag, writable) }
          }
          .disabled(busy || name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || kinds.isEmpty)
          .accessibilityIdentifier("calendar-create")
        }
      }
      .navigationTitle(account ? "New sync account" : "New subscription")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(busy) }
      }
    }
  }
}

private struct CalendarSecretSheet: View {
  let secret: CalendarSecret
  let onDone: () -> Void
  @Environment(\.openURL) private var openURL
  @Environment(\.scenePhase) private var scenePhase

  var body: some View {
    NavigationStack {
      NativeForm {
        switch secret {
        case .subscription(let created):
          Section {
            field("Address", created.url, sensitive: true)
          } header: {
            Text(created.name)
          } footer: {
            Text("Save this address now. It will not be shown again.")
          }
          Section {
            if let webcal = CalendarSettings.webcalURL(created.url) {
              Button("Add to Calendar") { openURL(webcal) }.accessibilityIdentifier("calendar-add-subscription")
            }
            ShareLink(item: CalendarSettings.shareText(name: created.name, address: created.url)) {
              Text("Share address")
            }
          }
        case .account(let created):
          Section {
            field("Address", created.serverUrl, sensitive: false)
            field("User", created.username, sensitive: false)
            field("Password", created.password, sensitive: true)
          } header: {
            Text(created.name)
          } footer: {
            Text("Save these now. The password will not be shown again.")
          }
          ForEach(CalendarSettings.addressNotices(address: created.serverUrl, insecureTransport: created.insecureTransport), id: \.self) { notice in
            Section {
              switch notice {
              case .insecure:
                Text("This address uses plain http, so the password can be read on the network. Use https before adding it to a calendar app.")
              case .localOnly:
                Text("This address only works on this device. Set the public address of the server to use it from a calendar app.")
              }
            }.foregroundStyle(NativePalette.destructive)
          }
          Section {
            Text("Open Settings, then Calendar, then Accounts, then Add Account, then Other, then Add CalDAV Account. Enter the address, user and password above.")
            ShareLink(item: CalendarSettings.shareText(name: created.name, address: created.serverUrl, username: created.username)) {
              Text("Share address")
            }
          } header: {
            Text("Add to Apple Calendar")
          }
        }
        Section { Button("Done", action: onDone).accessibilityIdentifier("calendar-secret-done") }
      }
      .navigationTitle("Calendar")
      .navigationBarTitleDisplayMode(.inline)
      // A secret never stays on screen once the app is no longer in front.
      .onChange(of: scenePhase) { _, phase in if phase != .active { onDone() } }
    }
    .interactiveDismissDisabled()
  }

  private func field(_ title: LocalizedStringKey, _ value: String, sensitive: Bool) -> some View {
    HStack {
      VStack(alignment: .leading, spacing: 2) {
        Text(title).font(.footnote).foregroundStyle(NativePalette.muted)
        Text(verbatim: value).textSelection(.enabled)
      }
      Spacer()
      Button("Copy") {
        // A secret is copied for this device only and expires, so it does not linger in Universal Clipboard.
        UIPasteboard.general.setItems(
          [[UIPasteboard.typeAutomatic: value]],
          options: sensitive ? [.localOnly: true, .expirationDate: Date().addingTimeInterval(120)] : [:])
      }.buttonStyle(.borderless)
    }
  }
}
