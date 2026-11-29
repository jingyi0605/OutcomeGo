import XCTest

@MainActor final class LocalizationUITests: XCTestCase {
  func testEnglishOverrideOnSimplifiedChineseSystem() {
    assertWelcome(language: "en-US", system: "zh-Hans", title: "Welcome to OutcomeGo", button: "Get started")
  }

  func testChineseOverrideOnEnglishSystem() {
    assertWelcome(language: "zh-CN", system: "en", title: "欢迎使用 OutcomeGo", button: "开始使用")
  }

  func testFollowsSimplifiedChineseSystem() {
    assertWelcome(language: "system", system: "zh-Hans", title: "欢迎使用 OutcomeGo", button: "开始使用")
  }

  private func assertWelcome(language: String, system: String, title: String, button: String) {
    let app = XCUIApplication()
    app.launchArguments = ["--ui-testing", "--show-login", "-AppleLanguages", "(\(system))", "-language", language]
    app.launch()
    let heading = app.staticTexts["wizard-title"]
    guard heading.waitForExistence(timeout: 30) else {
      return XCTFail("The welcome screen did not appear.")
    }
    XCTAssertEqual(heading.label, title)
    XCTAssertEqual(app.buttons["get-started"].label, button)
    XCTAssertTrue(app.buttons["install-server-hint"].exists)
  }
}
