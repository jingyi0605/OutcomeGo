import Foundation
import XCTest
@testable import OutcomeGoCore

final class PluginLocalizationTests: XCTestCase {
  private let chinese = PluginLocalization(locale: Locale(identifier: "zh-Hans"))
  private let english = PluginLocalization(locale: Locale(identifier: "en-US"))

  func testMarketplaceUsesPackageAndDesktopCopy() {
    let description = "Search, read, create, organize, share, and comment on files."
    XCTAssertEqual(chinese.text(description, pluginKey: "google-drive"), "搜索、阅读、创建、整理、共享文件并发表评论。")
    XCTAssertEqual(english.text(description, pluginKey: "google-drive"), description)
    XCTAssertEqual(chinese.text(description, pluginKey: "custom"), description)
    XCTAssertEqual(chinese.text("Featured"), "精选")
    XCTAssertEqual(chinese.text("Authorize"), "授权")
    XCTAssertEqual(chinese.text("Added"), "已添加")
  }

  func testFieldCopyPreservesValuesAndIdentifiers() {
    let field: JSON = .object([
      "key": .string("clientId"), "label": .string("OAuth client ID"),
      "placeholder": .string("Paste the client ID"), "helpText": .string("OAuth client ID"),
      "default": .string("OAuth client ID"), "enum": .array([.string("OAuth client ID")]),
    ])
    let localized = chinese.field(field, pluginKey: "google-drive")
    XCTAssertEqual(localized["label"].string, "OAuth 客户端 ID")
    XCTAssertEqual(localized["placeholder"].string, "粘贴客户端 ID")
    XCTAssertEqual(localized["helpText"], localized["label"])
    XCTAssertEqual(localized["key"], field["key"])
    XCTAssertEqual(localized["default"], field["default"])
    XCTAssertEqual(localized["enum"], field["enum"])
    XCTAssertEqual(english.field(field, pluginKey: "google-drive"), field)
  }
}
