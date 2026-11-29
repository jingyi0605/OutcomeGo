import Foundation

struct SidebarLayoutVersion: Equatable {
  private let revision: Int
  private let updatedAt: String
  private let date: Date

  init?(_ value: JSON) {
    let updatedAt = value["updatedAt"].string
    guard case .number(let number) = value["revision"], let revision = Int(exactly: number),
      (0...9_007_199_254_740_991).contains(revision),
      let date = (try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(updatedAt))
        ?? (try? Date.ISO8601FormatStyle().parse(updatedAt)) else { return nil }
    self.revision = revision
    self.updatedAt = updatedAt
    self.date = date
  }

  func accepts(_ incoming: Self) -> Bool {
    self == incoming || (incoming.revision > revision && incoming.date > date)
  }

  func writeBody(_ layout: JSON) -> JSON {
    var body = layout
    body["baseRevision"] = .number(Double(revision))
    body["baseUpdatedAt"] = .string(updatedAt)
    return body
  }
}

struct SidebarSettings {
  let layout: JSON
  let version: SidebarLayoutVersion?
  let keepsLocalDetails: Bool

  private static let sharedKeys = ["pinnedIds", "sections", "sectionByChannel"]

  init?(_ root: JSON, keeping local: JSON) {
    guard root["valid"].bool else { return nil }
    let settings = root["settings"]
    let version = SidebarLayoutVersion(settings["sidebarMeta"])
    let preferences = settings["sidebarPreferences"]
    if preferences["version"] == .number(2) {
      self.init(layout: preferences, version: version, keepsLocalDetails: false)
      return
    }

    let pins = settings["pinnedAgentIds"]
    let rawSections = settings["sidebarSections"]
    guard version != nil || pins != .null || rawSections != .null else { return nil }
    var layout = local
    if pins != .null || rawSections != .null {
      let sections = rawSections.array.filter {
        let id = $0["id"].string
        return !id.isEmpty && id != "__agents__"
      }
      var assignments: [String: JSON] = [:]
      for section in sections {
        for channelID in section["agentIds"].array where !channelID.string.isEmpty {
          assignments[channelID.string] = section["id"]
        }
      }
      layout["pinnedIds"] = .array(pins.array)
      layout["sections"] = .array(sections.map { section in
        .object(["id": section["id"], "name": section["name"], "collapsed": section["isCollapsed"]])
      })
      layout["sectionByChannel"] = .object(assignments)
    }
    self.init(layout: layout, version: version, keepsLocalDetails: true)
  }

  private init(layout: JSON, version: SidebarLayoutVersion?, keepsLocalDetails: Bool) {
    self.layout = layout
    self.version = version
    self.keepsLocalDetails = keepsLocalDetails
  }

  static func sharedLayoutChanged(_ current: JSON, _ next: JSON) -> Bool {
    let currentSections = Set(current["sections"].array.map { $0["id"] })
    let nextSections = Set(next["sections"].array.map { $0["id"] })
    return current["pinnedIds"] != next["pinnedIds"] || current["sections"] != next["sections"]
      || current["sectionByChannel"].object.filter { currentSections.contains($0.value) }
        != next["sectionByChannel"].object.filter { nextSections.contains($0.value) }
  }

  static func mergeSharedLayout(_ remote: JSON, into local: JSON) -> JSON {
    var layout = local
    for key in sharedKeys { layout[key] = remote[key] }
    return layout
  }
}
