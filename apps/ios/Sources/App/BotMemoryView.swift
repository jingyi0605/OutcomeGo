import SwiftUI

struct BotMemoryView: View {
  private enum Tab: Hashable { case memories, history }
  private enum Confirmation: Identifiable {
    case delete(BotMemory?)
    case restore(BotMemorySnapshot)

    var id: String {
      switch self {
      case .delete(let memory): "delete-" + (memory?.id ?? "all")
      case .restore(let snapshot): "restore-" + snapshot.id
      }
    }

    var title: LocalizedStringResource {
      switch self {
      case .delete(nil): "Clear all memories?"
      case .delete: "Delete this memory?"
      case .restore: "Restore this snapshot?"
      }
    }

    var message: LocalizedStringResource {
      switch self {
      case .delete(nil):
        "This permanently deletes this bot’s memories and their change history. Earlier messages and pending learning may teach the bot these facts again. Shared user memories stay."
      case .delete:
        "This permanently deletes this memory and its content from change history. Earlier messages and other memories may still mention it."
      case .restore(let snapshot):
        snapshot.beforeCuration
          ? "Memories added after curation will be retired and kept in history."
          : "Memories unique to the current state will be retired and kept in history."
      }
    }
  }

  private struct LoadID: Equatable {
    let tab: Tab
    let snapshotID: String?
    let revision: String?
    let reconnect: Int
    let refresh: Int
    let busy: Bool
    let foreground: Bool
  }

  @Environment(AppStore.self) private var store
  @Environment(\.scenePhase) private var scenePhase
  let botID: String
  let botName: String
  @State private var tab: Tab = .memories
  @State private var memories: BotMemories?
  @State private var curation: BotMemoryCuration?
  @State private var history: [BotMemorySnapshot]?
  @State private var detail: BotMemorySnapshotDetail?
  @State private var newIDs: Set<String> = []
  @State private var selectedMemoryID: String?
  @State private var selectedSnapshotID: String?
  @State private var comparing = false
  @State private var query = ""
  @State private var editing = false
  @State private var original: BotMemory?
  @State private var confirmation: Confirmation?
  @State private var choosingTime = false
  @State private var refresh = 0
  @State private var loading = true
  @State private var busy = false
  @State private var loadError: String?
  @State private var curationError: String?
  @State private var actionError: String?
  @State private var duplicate = false
  @State private var now = Date()

  private var basePath: String { "/api/v0/bots/" + API.segment(botID) }
  private var memoriesPath: String { basePath + "/memories" }
  private var curationPath: String { basePath + "/memory-curation" }
  private var historyPath: String { basePath + "/memory-snapshots" }
  private var visibleHistory: [BotMemorySnapshot]? {
    history?.filter { ($0.expiry ?? .distantFuture) > now }
  }
  private var currentSnapshot: BotMemorySnapshot? {
    visibleHistory?.first { $0.id == selectedSnapshotID }
  }
  private var currentMemory: BotMemory? {
    memories?.memories.first { $0.id == selectedMemoryID }
  }
  private var loadID: LoadID {
    LoadID(
      tab: tab, snapshotID: selectedSnapshotID, revision: store.memoryVersions[botID],
      reconnect: store.memoryReconnect, refresh: refresh, busy: busy, foreground: scenePhase == .active)
  }
  private var hasSelection: Bool {
    tab == .memories ? selectedMemoryID != nil : selectedSnapshotID != nil
  }
  private var editConflict: String? {
    guard let original else { return nil }
    let latest = memories?.memories.first { $0.id == original.id }
    return latest?.content != original.content || latest?.kind != original.kind
      ? L10n.text("This memory changed. Refresh and review the latest memory before saving again.") : nil
  }

  var body: some View {
    VStack(spacing: 0) {
      Picker("Memory view", selection: $tab) {
        Text("Memories").tag(Tab.memories)
        Text("Change history").tag(Tab.history)
      }.pickerStyle(.segmented)
        .padding(.horizontal, 20).padding(.vertical, 8)
        .disabled(busy)
      if loading || busy { ProgressView().frame(maxWidth: .infinity).padding(.vertical, 4) }
      NativeList {
        if let loadError {
          Section { InlineFailure(message: loadError, retry: { refresh += 1 }) }
        }
        if let actionError, !editing, confirmation == nil {
          Section { InlineFailure(message: actionError) }
        }
        if tab == .history {
          historyContent
        } else if let currentMemory {
          memoryDetail(currentMemory)
        } else {
          memoryList
        }
      }
      .scrollDismissesKeyboard(.interactively)
    }
    .navigationTitle(Text("Memories"))
    .navigationBarTitleDisplayMode(.inline)
    .toolbar(.visible, for: .navigationBar)
    .toolbar {
      if hasSelection {
        ToolbarItem(placement: .topBarLeading) {
          Button {
            if tab == .memories { selectedMemoryID = nil } else { selectedSnapshotID = nil }
            comparing = false
            actionError = nil
          } label: {
            Label(tab == .memories ? "All memories" : "Change history", systemImage: "chevron.backward")
          }.disabled(busy)
        }
      }
      ToolbarItem(placement: .topBarTrailing) {
        Button {
          actionError = nil
          refresh += 1
        } label: {
          Label("Refresh", systemImage: "arrow.clockwise")
        }.disabled(busy).accessibilityIdentifier("memory-refresh")
      }
    }
    .navigationBarBackButtonHidden(hasSelection || busy)
    .accessibilityIdentifier("bot-memory")
    .nativeCanvas()
    .onChange(of: tab) { actionError = nil }
    .onChange(of: store.unseenMemoryBots.contains(botID), initial: true) { _, unseen in
      if unseen { store.acknowledgeMemoryChanges(botID) }
    }
    .task(id: loadID) { [loadID] in await load(loadID) }
    .task(id: history?.compactMap(\.expiresAt)) {
      while !Task.isCancelled {
        now = Date()
        guard let expiry = history?.compactMap(\.expiry).filter({ $0 > now }).min() else { return }
        do { try await Task.sleep(for: .seconds(min(86_400, expiry.timeIntervalSince(now)))) }
        catch { return }
      }
    }
    .sheet(isPresented: $editing) {
      BotMemoryEditor(
        original: original, busy: busy, conflict: editConflict,
        error: duplicate ? L10n.text("This memory already exists.") : actionError,
        onChange: { duplicate = false },
        save: save)
        .interactiveDismissDisabled(busy)
    }
    .sheet(item: $confirmation) { target in
      confirmSheet(target)
        .presentationDetents([.medium, .large])
        .interactiveDismissDisabled(busy)
    }
    .sheet(isPresented: $choosingTime) {
      if let curation {
        BotMemoryTimePicker(time: curation.time) { time in
          choosingTime = false
          if time != curation.time { saveCuration(.object(["time": .string(time)])) }
        }.presentationDetents([.medium])
      }
    }
  }

  @ViewBuilder private var memoryList: some View {
    Section {
      curationControls
    } header: {
      Text(botName)
    }
    Section {
      HStack {
        Image(systemName: "magnifyingglass").foregroundStyle(NativePalette.muted)
        TextField("Search saved memories", text: $query).accessibilityIdentifier("memory-search")
        Button {
          original = nil
          duplicate = false
          actionError = nil
          editing = true
        } label: {
          Label("Add memory", systemImage: "plus").labelStyle(.iconOnly)
        }.buttonStyle(.borderless).disabled(busy || memories == nil)
          .accessibilityIdentifier("memory-add")
      }

      if selectedMemoryID != nil, memories != nil {
        Text("The selected memory was replaced or removed.").foregroundStyle(NativePalette.muted)
      }

      if let memories {
        let term = query.trimmingCharacters(in: .whitespacesAndNewlines)
        let filtered = memories.memories.filter { term.isEmpty || $0.content.range(of: term, options: .caseInsensitive) != nil }
        if filtered.isEmpty {
          Text(term.isEmpty ? "No saved memories yet." : "No matching memories.")
            .foregroundStyle(NativePalette.muted)
        }
        ForEach(filtered) { memory in
          Button {
            selectedMemoryID = memory.id
            newIDs.remove(memory.id)
            actionError = nil
          } label: {
            memoryRow(memory.content, subtitle: memoryMetadata(memory), isNew: newIDs.contains(memory.id))
          }.buttonStyle(.plain).disabled(busy)
        }
      }
    }
    if let memories {
      Section {
        Button("Clear memories", role: .destructive) {
          actionError = nil
          confirmation = .delete(nil)
        }.disabled(memories.total == 0 || busy).accessibilityIdentifier("memory-clear")
      } footer: {
        VStack(alignment: .leading, spacing: 5) {
          HStack {
            Text("\(memories.total) saved memories")
            if !newIDs.isEmpty { Text("· \(newIDs.count) new") }
          }
          if memories.total > memories.limit {
            Text("Showing the first \(memories.limit) memories. Search filters these entries. Clearing removes all \(memories.total) memories.")
          }
        }
      }
    }
  }

  @ViewBuilder private func memoryDetail(_ memory: BotMemory) -> some View {
    Section("Content") {
      Text(memory.content).textSelection(.enabled)
      Text(memoryMetadata(memory)).font(.footnote).foregroundStyle(NativePalette.muted)
    }
    Section {
      Button("Edit memory") {
        original = memory
        duplicate = false
        actionError = nil
        editing = true
      }.accessibilityIdentifier("memory-edit")
      Button("Delete memory", role: .destructive) {
        actionError = nil
        confirmation = .delete(memory)
      }.accessibilityIdentifier("memory-delete")
    }.disabled(busy)
  }

  private var curationControls: some View {
    Group {
      Toggle(isOn: Binding(
        get: { curation?.enabled == true },
        set: { saveCuration(.object(["enabled": .bool($0)])) }
      )) {
        Label("Daily memory curation", systemImage: "sparkles")
      }.tint(NativePalette.toggle).disabled(curation == nil || busy)
        .accessibilityIdentifier("memory-curation-toggle")

      if let curation {
        Button {
          choosingTime = true
        } label: {
          LabeledContent {
            Text(curation.time).monospacedDigit()
          } label: {
            Text("Daily time")
          }
        }.disabled(!curation.enabled || busy).accessibilityIdentifier("memory-curation-time")

        Button {
          mutate(
            "Could not start memory curation. Try again.",
            conflict: "Memory curation is already running."
          ) {
            let result = try await request(curationPath + "/run", as: BotMemoryCurationRun.self, method: "POST")
            self.curation = result.curation
          }
        } label: {
          Label(curation.running ? "Curating…" : "Curate now", systemImage: "play")
        }.disabled(curation.running || busy).accessibilityIdentifier("memory-curate-now")

        Text(curationStatus(curation)).font(.footnote).foregroundStyle(NativePalette.muted)
      } else if curationError == nil {
        Text("Loading daily curation settings…").font(.footnote).foregroundStyle(NativePalette.muted)
      }
      if let curationError {
        InlineFailure(message: curationError, retry: { refresh += 1 })
      }
    }
  }

  @ViewBuilder private var historyContent: some View {
    if let snapshot = currentSnapshot {
      Section {
        Text(snapshotHeading(snapshot)).font(.subheadline)
        if let detail, detail.id == snapshot.id {
          ForEach(detail.changes.indices, id: \.self) { index in
            changeRow(detail.changes[index])
          }
          Button {
            comparing.toggle()
          } label: {
            Text(comparing ? "Hide snapshot" : "View snapshot")
          }.accessibilityIdentifier("memory-snapshot-compare")
        }
      }
      if let detail, detail.id == snapshot.id {
        if comparing {
          if let comparison = detail.comparison {
            factSection("Removed since snapshot", comparison.removed)
            factSection("Added since snapshot", comparison.added)
            factSection("Unchanged", comparison.unchanged)
          } else {
            factSection("Snapshot facts", detail.facts)
            Section { Text("Current facts unavailable for comparison.").foregroundStyle(NativePalette.muted) }
          }
        }
        Section {
          Button("Restore this snapshot") {
            actionError = nil
            confirmation = .restore(snapshot)
          }.disabled(busy).accessibilityIdentifier("memory-snapshot-restore")
        }
      }
    } else if let visibleHistory {
      Section {
        if selectedSnapshotID != nil {
          Text("This snapshot is no longer available.").foregroundStyle(NativePalette.muted)
        }
        if visibleHistory.isEmpty {
          Text("No memory history yet.").foregroundStyle(NativePalette.muted)
        }
        ForEach(visibleHistory) { snapshot in
          Button {
            selectedSnapshotID = snapshot.id
            comparing = false
            actionError = nil
          } label: {
            memoryRow(snapshotHeading(snapshot), subtitle: snapshotSummary(snapshot))
          }.buttonStyle(.plain).disabled(busy)
        }
      }
    }
  }

  private func memoryRow(_ title: String, subtitle: String, isNew: Bool = false) -> some View {
    HStack(spacing: 8) {
      VStack(alignment: .leading, spacing: 4) {
        Text(title).lineLimit(2).foregroundStyle(NativePalette.text)
        Text(subtitle).font(.footnote).foregroundStyle(NativePalette.muted)
      }.frame(maxWidth: .infinity, alignment: .leading)
      if isNew { Text("New").font(.caption).foregroundStyle(NativePalette.link) }
      Image(systemName: "chevron.right").font(.footnote).foregroundStyle(NativePalette.muted)
        .accessibilityHidden(true)
    }.contentShape(Rectangle())
  }

  @ViewBuilder private func changeRow(_ change: BotMemorySnapshotDetail.Change) -> some View {
    let erased = L10n.text("Permanently deleted")
    VStack(alignment: .leading, spacing: 5) {
      Text(operationLabel(change.op)).font(.subheadline.weight(.semibold))
      if let content = change.op == "forget" || change.erased == true ? erased : change.fact {
        Text(content).textSelection(.enabled)
      }
      if let previous = change.from, let content = previous.erased == true ? erased : previous.fact {
        Text("Previous memory").font(.caption).foregroundStyle(NativePalette.muted)
        Text(content).textSelection(.enabled)
      }
      if let reason = change.reason, !reason.isEmpty {
        Text("Reason · \(reasonLabel(reason))").font(.footnote).foregroundStyle(NativePalette.muted)
      }
    }
  }

  private func factSection(_ title: LocalizedStringResource, _ facts: [BotMemorySnapshotFact]) -> some View {
    let heading = "\(L10n.text(title)) (\(facts.count))"
    return Section {
      ForEach(facts) { fact in
        VStack(alignment: .leading, spacing: 4) {
          Text(fact.fact).textSelection(.enabled)
          Text(tierLabel(fact.tier)).font(.footnote).foregroundStyle(NativePalette.muted)
        }
      }
    } header: {
      Text(verbatim: heading)
    }
  }

  private func confirmSheet(_ target: Confirmation) -> some View {
    NavigationStack {
      NativeForm {
        Section {
          Text(target.message)
          if case .delete(let entry?) = target {
            Text(entry.content).font(.footnote).foregroundStyle(NativePalette.muted)
          }
          if let actionError { InlineFailure(message: actionError) }
        }
        Section {
          switch target {
          case .delete(let entry):
            Button(entry == nil ? "Clear all memories" : "Delete memory", role: .destructive) {
              mutate("Could not delete memories. Try again.") {
                let path = entry.map { memoriesPath + "/" + API.segment($0.id) } ?? memoriesPath
                install(try await request(path, as: BotMemories.self, method: "DELETE"), markNew: false)
                selectedMemoryID = nil
                confirmation = nil
              }
            }
          case .restore(let snapshot):
            Button("Restore") {
              mutate("Could not restore memory snapshot. Try again.") {
                let path = historyPath + "/" + API.segment(snapshot.id) + "/restore"
                install(try await request(path, as: BotMemories.self, method: "POST"), markNew: false)
                selectedMemoryID = nil
                selectedSnapshotID = nil
                comparing = false
                confirmation = nil
              }
            }
          }
        }.disabled(busy)
      }.navigationTitle(Text(target.title)).navigationBarTitleDisplayMode(.inline)
        .toolbar {
          ToolbarItem(placement: .cancellationAction) {
            Button("Cancel") { confirmation = nil; actionError = nil }.disabled(busy)
          }
        }
    }
  }

  private func request<T: Decodable>(
    _ path: String, as type: T.Type, method: String = "GET", body: JSON? = nil
  ) async throws -> T {
    try await store.request(path, method: method, body: body).decode(type)
  }

  private func load(_ id: LoadID) async {
    guard !id.busy, id.foreground else { return }
    loading = true
    loadError = nil
    defer { if loadID == id { loading = false } }
    if id.tab == .memories {
      async let settings: Void = loadCuration(id)
      do {
        let result = try await request(memoriesPath, as: BotMemories.self)
        guard !Task.isCancelled, loadID == id else { return }
        install(result, markNew: true)
      } catch {
        guard !Task.isCancelled, loadID == id else { return }
        loadError = L10n.text("Could not load memories. Try again.")
      }
      await settings
    } else {
      detail = nil
      do {
        let latest = try await request(historyPath, as: [BotMemorySnapshot].self)
        guard !Task.isCancelled, loadID == id else { return }
        history = latest
        if let snapshotID = id.snapshotID,
          latest.contains(where: { $0.id == snapshotID && ($0.expiry ?? .distantFuture) > Date() }) {
          let result = try await request(historyPath + "/" + API.segment(snapshotID), as: BotMemorySnapshotDetail.self)
          guard !Task.isCancelled, loadID == id else { return }
          detail = result
        }
      } catch {
        guard !Task.isCancelled, loadID == id else { return }
        loadError = L10n.text("Could not load memory history. Try again.")
      }
    }
  }

  private func loadCuration(_ id: LoadID) async {
    do {
      let result = try await request(curationPath, as: BotMemoryCuration.self)
      guard !Task.isCancelled, loadID == id else { return }
      curation = result
      curationError = nil
    } catch {
      guard !Task.isCancelled, loadID == id else { return }
      curationError = L10n.text("Could not load daily memory curation settings.")
    }
  }

  private func install(_ result: BotMemories, markNew: Bool) {
    let ids = Set(result.memories.map(\.id))
    if markNew, let memories {
      newIDs.formUnion(ids.subtracting(memories.memories.map(\.id)))
    }
    newIDs.formIntersection(ids)
    memories = result
  }

  private func mutate(
    _ failure: LocalizedStringResource, conflict: LocalizedStringResource? = nil,
    action: @escaping @MainActor () async throws -> Void
  ) {
    guard !busy else { return }
    busy = true
    actionError = nil
    Task {
      defer { refresh += 1; busy = false }
      do { try await action() }
      catch is CancellationError {}
      catch let error as APIError where error.status == 409 && conflict != nil {
        actionError = conflict.map { L10n.text($0) }
      }
      catch { actionError = L10n.text(failure) }
    }
  }

  private func save(_ draft: BotMemoryDraft) {
    guard draft.isValid, editConflict == nil else { return }
    let edited = original
    mutate(
      "Could not save memory. Try again.",
      conflict: "This memory changed. Refresh and review the latest memory before saving again."
    ) {
      let path = edited.map { memoriesPath + "/" + API.segment($0.id) } ?? memoriesPath
      let result = try await request(
        path, as: BotMemories.self, method: edited == nil ? "POST" : "PATCH", body: JSON.encode(draft))
      install(result, markNew: false)
      if edited == nil, result.saved == false {
        duplicate = true
        return
      }
      selectedMemoryID = result.savedId ?? edited?.id
      if let selectedMemoryID { newIDs.remove(selectedMemoryID) }
      editing = false
    }
  }

  private func saveCuration(_ patch: JSON) {
    mutate("Could not save daily memory curation settings.") {
      curation = try await request(curationPath, as: BotMemoryCuration.self, method: "PATCH", body: patch)
    }
  }

  private func memoryMetadata(_ memory: BotMemory) -> String {
    let date = memoryDate(memory.createdAt).ISO8601Format(.iso8601.year().month().day().dateSeparator(.dash))
    return [tierLabel(memory.kind.rawValue), date, sourceLabel(memory.origin)].joined(separator: " · ")
  }

  private func snapshotHeading(_ snapshot: BotMemorySnapshot) -> String {
    memoryDate(snapshot.createdAt).formatted(date: .abbreviated, time: .shortened) + " · " + sourceLabel(snapshot.source)
  }

  private func snapshotSummary(_ snapshot: BotMemorySnapshot) -> String {
    if snapshot.beforeCuration {
      let remaining = Int(ceil((snapshot.expiry ?? now).timeIntervalSince(now) / 86_400))
      return L10n.text("Before curation · \(snapshot.factCount) facts · \(remaining) days remaining")
    }
    return ["add", "replace", "retire", "forget"].map {
      "\(operationLabel($0)) \(snapshot.counts[$0, default: 0])"
    }.joined(separator: " · ")
  }

  private func curationStatus(_ settings: BotMemoryCuration) -> String {
    if settings.running { return L10n.text("Memory curation is running…") }
    let status: LocalizedStringResource? = switch settings.lastStatus {
    case "completed": "Completed"
    case "partial": "Reached per-run limit (can continue)"
    case "skipped": settings.lastSkipReason == "no_memory_changes" ? "Skipped (no changes)" : "Skipped"
    case "failed": "Failed"
    case "cancelled": "Cancelled"
    default: nil
    }
    if let timestamp = settings.lastRunAt, let status {
      let formatter = DateFormatter()
      formatter.dateStyle = .short
      formatter.timeStyle = .short
      formatter.timeZone = TimeZone(identifier: settings.timeZone) ?? .gmt
      let time = formatter.string(from: memoryDate(timestamp))
      return L10n.text("Last run · \(time) · \(L10n.text(status))")
    }
    return settings.enabled
      ? L10n.text("Runs daily at \(settings.time) (\(settings.timeZone))")
      : L10n.text("Daily memory curation is off.")
  }
}

private struct BotMemoryEditor: View {
  @Environment(\.dismiss) private var dismiss
  let original: BotMemory?
  let busy: Bool
  let conflict: String?
  let error: String?
  let onChange: () -> Void
  let save: (BotMemoryDraft) -> Void
  @State private var content: String
  @State private var kind: BotMemoryKind
  @State private var reason = ""

  init(
    original: BotMemory?, busy: Bool, conflict: String?, error: String?,
    onChange: @escaping () -> Void, save: @escaping (BotMemoryDraft) -> Void
  ) {
    self.original = original
    self.busy = busy
    self.conflict = conflict
    self.error = error
    self.onChange = onChange
    self.save = save
    _content = State(initialValue: original?.content ?? "")
    _kind = State(initialValue: original?.kind ?? .profile)
  }

  private var draft: BotMemoryDraft {
    let reason = reason.trimmingCharacters(in: .whitespacesAndNewlines)
    return BotMemoryDraft(content: content, kind: kind, reason: reason.isEmpty ? nil : reason)
  }

  var body: some View {
    NavigationStack {
      NativeForm {
        Section("Content") {
          TextField("Content", text: $content, axis: .vertical).lineLimit(4...10)
            .accessibilityIdentifier("memory-editor-content")
          Text(verbatim: "\(content.utf16.count)/500").font(.footnote)
            .foregroundStyle(content.utf16.count > 500 ? NativePalette.destructive : NativePalette.muted)
        }
        Section {
          Picker("Memory type", selection: $kind) {
            ForEach(BotMemoryKind.allCases, id: \.self) { Text(tierLabel($0.rawValue)).tag($0) }
          }
          TextField("Reason (optional)", text: $reason).accessibilityIdentifier("memory-editor-reason")
          Text(verbatim: "\(reason.utf16.count)/200").font(.footnote)
            .foregroundStyle(reason.utf16.count > 200 ? NativePalette.destructive : NativePalette.muted)
        }
        if let message = conflict ?? error { Section { InlineFailure(message: message) } }
      }
      .disabled(busy)
      .navigationTitle(original == nil ? "Add memory" : "Edit memory")
      .navigationBarTitleDisplayMode(.inline)
      .onChange(of: content) { onChange() }
      .onChange(of: kind) { onChange() }
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(busy) }
        ToolbarItem(placement: .confirmationAction) {
          Button("Save") { save(draft) }.disabled(busy || conflict != nil || !draft.isValid)
        }
      }
    }
  }
}

private struct BotMemoryTimePicker: View {
  @Environment(\.dismiss) private var dismiss
  @State private var selection: Date
  let save: (String) -> Void

  init(time: String, save: @escaping (String) -> Void) {
    let parts = time.split(separator: ":").compactMap { Int($0) }
    let minutes = (parts.first ?? 0) * 60 + (parts.last ?? 0)
    _selection = State(initialValue: Date(timeIntervalSince1970: Double(minutes * 60)))
    self.save = save
  }

  var body: some View {
    NavigationStack {
      DatePicker("Daily time", selection: $selection, displayedComponents: .hourAndMinute)
        .datePickerStyle(.wheel)
        .environment(\.timeZone, .gmt)
        .labelsHidden()
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .nativeCanvas()
        .navigationTitle("Daily time")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
          ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
          ToolbarItem(placement: .confirmationAction) {
            Button("Save") {
              let calendar = Calendar(identifier: .gregorian)
              let time = calendar.dateComponents(in: .gmt, from: selection)
              save(String(format: "%02d:%02d", time.hour ?? 0, time.minute ?? 0))
            }
          }
        }
    }
  }
}

private func tierLabel(_ tier: String) -> String {
  let label: LocalizedStringResource = switch tier {
  case "profile": "Memory profile"
  case "log": "Journal"
  case "note": "Note"
  default: "Unknown"
  }
  return L10n.text(label)
}

private func operationLabel(_ op: String) -> String {
  let label: LocalizedStringResource = switch op {
  case "add": "Added"
  case "replace": "Replaced"
  case "retire": "Retired"
  case "forget": "Deleted"
  default: "Unknown"
  }
  return L10n.text(label)
}

private func sourceLabel(_ source: String?) -> String {
  let label: LocalizedStringResource = switch source {
  case "tool": "Bot"
  case "bot": "Bot conversation"
  case "extract": "Background extraction"
  case "template": "Template"
  case "owner": "Memory owner"
  case "curation": "Daily curation"
  case "restore": "Restore"
  case "baseline": "Initial state"
  default: "Unknown"
  }
  return L10n.text(label)
}

private func reasonLabel(_ reason: String) -> String {
  let label: LocalizedStringResource
  switch reason {
  case "merge", "Merged duplicate facts during curation": label = "Merged duplicate facts during curation"
  case "restore": label = "Restored from snapshot"
  case "extraction", "Removed during background extraction": label = "Removed during background extraction"
  case "Added by owner": label = "Added by owner"
  case "Updated by owner": label = "Updated by owner"
  case "Added during conversation": label = "Added during conversation"
  case "Corrected during conversation": label = "Corrected during conversation"
  case "Learned from conversation": label = "Learned from conversation"
  case "Corrected from conversation": label = "Corrected from conversation"
  case "Imported from template": label = "Imported from template"
  default: return reason
  }
  return L10n.text(label)
}
