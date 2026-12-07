import Foundation

enum BotMemoryKind: String, Codable, CaseIterable {
  case profile, log
}

struct BotMemory: Decodable, Identifiable, Equatable {
  let id: String
  let content: String
  let kind: BotMemoryKind
  let createdAt: Int64
  let origin: String?
}

struct BotMemories: Decodable {
  let memories: [BotMemory]
  let total: Int
  let limit: Int
  let saved: Bool?
  let savedId: String?
}

struct BotMemoryDraft: Encodable {
  var content: String
  var kind: BotMemoryKind
  var reason: String?

  var isValid: Bool {
    !content.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && content.utf16.count <= 500
      && (reason?.trimmingCharacters(in: .whitespacesAndNewlines).utf16.count ?? 0) <= 200
  }
}

struct BotMemoryCuration: Decodable {
  let enabled: Bool
  let time: String
  let timeZone: String
  let activeRunId: String?
  let lastRunAt: Int64?
  let lastStatus: String?
  let lastSkipReason: String?

  var running: Bool { activeRunId != nil || lastStatus == "queued" || lastStatus == "running" }
}

struct BotMemoryCurationRun: Decodable {
  let curation: BotMemoryCuration
}

struct BotMemorySnapshot: Decodable, Identifiable {
  let id: String
  let createdAt: Int64
  let kind: String
  let source: String
  let expiresAt: Int64?
  let factCount: Int
  let counts: [String: Int]

  var beforeCuration: Bool { kind == "pre_curation" }
  var expiry: Date? { expiresAt.map(memoryDate) }
}

struct BotMemorySnapshotFact: Decodable, Identifiable {
  struct Key: Hashable { let logicalId: String; let tier: String }

  let logicalId: String
  let fact: String
  let tier: String
  var id: Key { Key(logicalId: logicalId, tier: tier) }
}

struct BotMemorySnapshotDetail: Decodable {
  struct Change: Decodable {
    struct Previous: Decodable {
      let fact: String?
      let erased: Bool?
    }

    let op: String
    let fact: String?
    let erased: Bool?
    let reason: String?
    let from: Previous?
  }

  let id: String
  let facts: [BotMemorySnapshotFact]
  let currentFacts: [BotMemorySnapshotFact]?
  let changes: [Change]

  var comparison: (removed: [BotMemorySnapshotFact], added: [BotMemorySnapshotFact], unchanged: [BotMemorySnapshotFact])? {
    guard let currentFacts else { return nil }
    let oldKeys = Set(facts.map(\.id))
    let currentKeys = Set(currentFacts.map(\.id))
    return (
      facts.filter { !currentKeys.contains($0.id) },
      currentFacts.filter { !oldKeys.contains($0.id) },
      facts.filter { currentKeys.contains($0.id) }
    )
  }
}

func memoryDate(_ timestamp: Int64) -> Date {
  Date(timeIntervalSince1970: Double(timestamp) / 1_000)
}
