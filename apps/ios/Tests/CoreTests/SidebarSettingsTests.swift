import XCTest

@testable import OutcomeGoCore

final class SidebarSettingsTests: XCTestCase {
  private func json(_ source: String) throws -> JSON {
    try JSONDecoder().decode(JSON.self, from: Data(source.utf8))
  }

  func testServerPinsAndSectionsUseChannelIDsAndKeepLocalDetails() throws {
    let root = try json("""
      {"valid":true,"settings":{
        "pinnedAgentIds":["channel-two","channel-one"],
        "sidebarSections":[
          {"id":"work","name":"Work","agentIds":["channel-three"],"isCollapsed":true},
          {"id":"personal","name":"Personal","agentIds":[],"isCollapsed":false},
          {"id":"__agents__","name":"Unassigned","agentIds":["channel-four"],"isCollapsed":false}
        ],
        "sidebarMeta":{"revision":4,"updatedAt":"2026-11-29T00:00:00.000Z"}
      }}
      """)
    let local = try json("""
      {"version":2,"pinnedIds":["cached"],"unreadIds":["channel-three"],
       "sections":[],"sectionByChannel":{"cached":"old"},
       "unassignedCollapsed":true,"channelOrderByGroup":{"work":["channel-three"]}}
      """)
    let snapshot = try XCTUnwrap(SidebarSettings(root, keeping: local))
    XCTAssertEqual(snapshot.layout["pinnedIds"], .array([.string("channel-two"), .string("channel-one")]))
    XCTAssertEqual(snapshot.layout["sections"], try json("""
      [{"id":"work","name":"Work","collapsed":true},
       {"id":"personal","name":"Personal","collapsed":false}]
      """))
    XCTAssertEqual(snapshot.layout["sectionByChannel"], .object(["channel-three": .string("work")]))
    for field in ["unreadIds", "unassignedCollapsed", "channelOrderByGroup"] {
      XCTAssertEqual(snapshot.layout[field], local[field])
    }
    let version = try XCTUnwrap(snapshot.version)
    let body = version.writeBody(snapshot.layout)
    XCTAssertEqual(body["baseRevision"], .number(4))
    XCTAssertEqual(body["baseUpdatedAt"], .string("2026-11-29T00:00:00.000Z"))
    XCTAssertEqual(snapshot.layout["baseRevision"], .null)
    let olderVersion = try XCTUnwrap(SidebarLayoutVersion(try json("""
      {"revision":3,"updatedAt":"2026-11-28T00:00:00.000Z"}
      """)))
    XCTAssertTrue(olderVersion.accepts(version))
    XCTAssertFalse(version.accepts(olderVersion))
    XCTAssertTrue(version.accepts(version))
    let mismatchedVersion = try XCTUnwrap(SidebarLayoutVersion(try json("""
      {"revision":5,"updatedAt":"2026-11-28T00:00:00.000Z"}
      """)))
    XCTAssertFalse(version.accepts(mismatchedVersion))
  }

  func testExplicitEmptyServerLayoutClearsCachedPinsAndGroups() throws {
    let local = try json("""
      {"version":2,"pinnedIds":["cached"],"sections":[{"id":"work"}],
       "sectionByChannel":{"cached":"work"}}
      """)
    let root = try json(#"{"valid":true,"settings":{"pinnedAgentIds":[],"sidebarSections":[]}}"#)
    let layout = try XCTUnwrap(SidebarSettings(root, keeping: local)).layout
    XCTAssertEqual(layout["pinnedIds"], .array([]))
    XCTAssertEqual(layout["sections"], .array([]))
    XCTAssertEqual(layout["sectionByChannel"], .object([:]))
    var invalid = root
    invalid["valid"] = .bool(false)
    XCTAssertNil(SidebarSettings(invalid, keeping: local))
  }

  func testV2SettingsStillLoadAndTakePrecedence() throws {
    let root = try json("""
      {"valid":true,"settings":{"pinnedAgentIds":["legacy"],
       "sidebarPreferences":{"version":2,"pinnedIds":["v2"],"unreadIds":["server-unread"]}}}
      """)
    let snapshot = try XCTUnwrap(SidebarSettings(root, keeping: .null))
    XCTAssertEqual(snapshot.layout, root["settings"]["sidebarPreferences"])
    XCTAssertFalse(snapshot.keepsLocalDetails)
  }

  func testLocalSidebarChangesDoNotChangeTheSharedLayout() throws {
    let current = try json(#"{"sections":[{"id":"work"}],"sectionByChannel":{"channel-one":"work"}}"#)
    var next = current
    next["unreadIds"] = .array([.string("channel-one")])
    next["unassignedCollapsed"] = .bool(true)
    next["channelOrderByGroup"] = .object(["work": .array([.string("channel-one")])])
    next["sectionByChannel"]["channel-two"] = .string("")
    XCTAssertFalse(SidebarSettings.sharedLayoutChanged(current, next))
    next["sectionByChannel"]["channel-one"] = .string("")
    XCTAssertTrue(SidebarSettings.sharedLayoutChanged(current, next))
  }
}
