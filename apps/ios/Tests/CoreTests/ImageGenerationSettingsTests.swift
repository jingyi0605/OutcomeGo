import XCTest
@testable import OutcomeGoCore

final class ImageGenerationSettingsTests: XCTestCase {
  func testDecodesConfigurationAndNullableCapabilities() throws {
    let body = """
      {
        "model":{"providerId":"openai","modelId":"generator"},
        "editModel":null,
        "effectiveEditModel":{"providerId":"openai","modelId":"generator"},
        "maxCallsPerTurn":4,
        "catalogError":null,
        "providers":[{"providerId":"openrouter","name":"OpenRouter","models":[
          {"modelId":"editor","name":"Editor","textToImage":false,"editing":true,"maxInputImages":8},
          {"modelId":"manual","name":"Manual","textToImage":null,"editing":null,"maxInputImages":null}
        ]}]
      }
      """
    let settings = try JSONDecoder().decode(ImageGenerationSettings.self, from: Data(body.utf8))
    XCTAssertEqual(settings.model, ImageModelRef(providerId: "openai", modelId: "generator"))
    XCTAssertNil(settings.editModel)
    XCTAssertEqual(settings.effectiveEditModel, settings.model)
    XCTAssertEqual(settings.maxCallsPerTurn, 4)
    XCTAssertNil(settings.catalogError)
    let models = try XCTUnwrap(settings.providers.first?.models)
    XCTAssertEqual(models.first?.textToImage, false)
    XCTAssertEqual(models.first?.editing, true)
    XCTAssertEqual(models.first?.maxInputImages, 8)
    XCTAssertNil(models.last?.editing)
  }

  func testSavesAllThreeKeysAndUsesDedicatedTestDeadline() throws {
    let model = ImageModelRef(providerId: "openai", modelId: "image")
    let cleared = try JSON.encode(ImageGenerationSettingsUpdate(model: nil, editModel: nil, maxCallsPerTurn: nil))
    XCTAssertEqual(cleared, .object(["model": .null, "editModel": .null, "maxCallsPerTurn": .null]))
    let inherited = try JSON.encode(ImageGenerationSettingsUpdate(model: model, editModel: nil, maxCallsPerTurn: 2))
    XCTAssertEqual(inherited, .object([
      "model": .object(["providerId": .string("openai"), "modelId": .string("image")]),
      "editModel": .null, "maxCallsPerTurn": .number(2),
    ]))
    let test = try JSON.encode(ImageGenerationTestInput(model: model, mode: .edit))
    XCTAssertEqual(test, .object(["providerId": .string("openai"), "modelId": .string("image"), "mode": .string("edit")]))
    XCTAssertEqual(ImageGenerationTestInput.path, "/api/v0/server-settings/image-generation/test")
    XCTAssertEqual(ImageGenerationTestInput.testTimeout, 135)
  }

  func testRobotToggleDecodesWhenPresentAndRemainsNilOnOldServers() throws {
    var value: JSON = .object([
      "id": .string("bot"), "name": .string("Bot"), "title": .string(""), "description": .string(""),
      "icon": .string(""), "color": .string(""), "hasAvatar": .bool(false),
      "notificationsEnabled": .bool(true), "hiddenFromSidebar": .bool(false), "status": .string("active"),
      "conversationId": .string("chat"), "dmChannelId": .string("channel"),
    ])
    XCTAssertNil(try value.decode(Bot.self).imageGenerationEnabled)
    value["imageGenerationEnabled"] = .bool(false)
    XCTAssertEqual(try value.decode(Bot.self).imageGenerationEnabled, false)
    value["imageGenerationEnabled"] = .bool(true)
    XCTAssertEqual(try value.decode(Bot.self).imageGenerationEnabled, true)
  }
}
