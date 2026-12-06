import XCTest
@testable import OutcomeGoCore

final class BotModelSettingsTests: XCTestCase {
  func testBotDecodesModelEffectiveModelAndFallbackWithLegacyDefaults() throws {
    var payload: JSON = .object([
      "id": .string("bot-1"),
      "name": .string("Designer"),
      "title": .string("Design Lead"),
      "description": .string(""),
      "icon": .string("chip"),
      "color": .string("#A47952"),
      "hasAvatar": .bool(false),
      "notificationsEnabled": .bool(true),
      "hiddenFromSidebar": .bool(false),
      "status": .string("active"),
      "conversationId": .string("conv-1"),
      "dmChannelId": .string("chan-1"),
    ])

    let legacy = try payload.decode(Bot.self)
    XCTAssertNil(legacy.model)
    XCTAssertNil(legacy.effectiveModel)
    XCTAssertNil(legacy.inferenceFallback)

    payload["model"] = .object([
      "providerId": .string("openai"),
      "modelId": .string("gpt-5.4"),
      "reasoning": .string("high"),
    ])
    payload["effectiveModel"] = .object([
      "providerId": .string("openai"),
      "modelId": .string("gpt-5.4"),
      "reasoning": .string("high"),
    ])
    payload["inferenceFallback"] = .object([
      "fromLevel": .string("bot"),
      "toLevel": .string("global"),
      "requestedProviderId": .string("anthropic"),
      "requestedModelId": .string("claude-sonnet"),
      "reason": .string("provider_disconnected"),
    ])

    let configured = try payload.decode(Bot.self)
    XCTAssertEqual(
      configured.model,
      BotModelSelection(providerId: "openai", modelId: "gpt-5.4", reasoning: "high")
    )
    XCTAssertEqual(
      configured.effectiveModel,
      InferenceSelection(providerId: "openai", modelId: "gpt-5.4", reasoning: "high")
    )
    XCTAssertEqual(
      configured.inferenceFallback,
      InferenceFallbackRecord(
        fromLevel: "bot",
        toLevel: "global",
        requestedProviderId: "anthropic",
        requestedModelId: "claude-sonnet",
        reason: "provider_disconnected"
      )
    )

    payload["model"] = .null
    let cleared = try payload.decode(Bot.self)
    XCTAssertNil(cleared.model)
  }

  func testPatchBodyEncodesSelectionAndNullClear() {
    XCTAssertEqual(
      BotModelSelection.patchBody(nil),
      .object(["model": .null])
    )
    XCTAssertEqual(
      BotModelSelection.patchBody(
        BotModelSelection(providerId: " openrouter ", modelId: " anthropic/claude-sonnet-4 ", reasoning: "medium")
      ),
      .object([
        "model": .object([
          "providerId": .string("openrouter"),
          "modelId": .string("anthropic/claude-sonnet-4"),
          "reasoning": .string("medium"),
        ])
      ])
    )
    XCTAssertEqual(
      BotModelSelection.patchBody(
        BotModelSelection(providerId: "openai", modelId: "gpt-5.4", reasoning: "   ")
      ),
      .object([
        "model": .object([
          "providerId": .string("openai"),
          "modelId": .string("gpt-5.4"),
        ])
      ])
    )
  }

  func testCatalogReasoningLevelsMatchServerContract() {
    XCTAssertEqual(
      ModelSetupCatalog.reasoningLevels,
      ["off", "minimal", "low", "medium", "high", "xhigh", "max"]
    )
    XCTAssertEqual(ModelSetupCatalog.reasoningLabel("off"), "Off")
    XCTAssertEqual(ModelSetupCatalog.reasoningLabel("xhigh"), "Extra high")
    XCTAssertEqual(ModelSetupCatalog.reasoningLabel("high"), "High")
  }
}
