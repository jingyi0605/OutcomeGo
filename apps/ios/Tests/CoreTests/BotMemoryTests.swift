import Foundation
import XCTest

@testable import OutcomeGoCore

final class BotMemoryTests: XCTestCase {
  func testSnapshotComparisonIncludesTierMovesAndPreservesErasure() throws {
    let json = """
      {
        "id":"snapshot",
        "facts":[
          {"logicalId":"moved","tier":"profile","fact":"A"},
          {"logicalId":"stable","tier":"note","fact":"B"}
        ],
        "currentFacts":[
          {"logicalId":"moved","tier":"log","fact":"A"},
          {"logicalId":"stable","tier":"note","fact":"B"}
        ],
        "changes":[
          {"op":"replace","fact":"B","from":{"fact":null,"erased":true}},
          {"op":"forget","logicalId":"erased"}
        ]
      }
      """
    let detail = try JSONDecoder().decode(BotMemorySnapshotDetail.self, from: Data(json.utf8))
    let comparison = try XCTUnwrap(detail.comparison)
    XCTAssertEqual(comparison.removed.map(\.tier), ["profile"])
    XCTAssertEqual(comparison.added.map(\.tier), ["log"])
    XCTAssertEqual(comparison.unchanged.map(\.logicalId), ["stable"])
    XCTAssertNil(detail.changes[0].from?.fact)
    XCTAssertEqual(detail.changes[0].from?.erased, true)
    XCTAssertNil(detail.changes[1].fact)
  }

  func testDraftMatchesDesktopUTF16Limits() {
    var draft = BotMemoryDraft(content: String(repeating: "🌱", count: 250), kind: .log, reason: nil)
    XCTAssertTrue(draft.isValid)
    draft.content += "a"
    XCTAssertFalse(draft.isValid)
    draft.content = "  "
    XCTAssertFalse(draft.isValid)
    draft.content = "Fact"
    draft.reason = String(repeating: "🌱", count: 101)
    XCTAssertFalse(draft.isValid)
  }
}
