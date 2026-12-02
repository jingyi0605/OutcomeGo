import Foundation

public struct ImageModelRef: Codable, Hashable, Sendable {
  public var providerId: String
  public var modelId: String

  public init(providerId: String, modelId: String) {
    self.providerId = providerId
    self.modelId = modelId
  }
}

public struct ImageGenerationModel: Codable, Identifiable, Sendable {
  public let modelId: String
  public let name: String
  public let textToImage: Bool?
  public let editing: Bool?
  public let maxInputImages: Int?
  public var id: String { modelId }
}

public struct ImageGenerationProvider: Codable, Identifiable, Sendable {
  public let providerId: String
  public let name: String
  public let models: [ImageGenerationModel]
  public let message: String?
  public var id: String { providerId }
}

public struct ImageGenerationSettings: Codable, Sendable {
  public let model: ImageModelRef?
  public let editModel: ImageModelRef?
  public let effectiveEditModel: ImageModelRef?
  public let maxCallsPerTurn: Int?
  public var providers: [ImageGenerationProvider]
  public var catalogError: String?

  public static let path = "/api/v0/server-settings/image-generation"
}

public struct ImageGenerationSettingsUpdate: Encodable, Sendable {
  public var model: ImageModelRef?
  public var editModel: ImageModelRef?
  public var maxCallsPerTurn: Int?

  public init(model: ImageModelRef?, editModel: ImageModelRef?, maxCallsPerTurn: Int?) {
    self.model = model
    self.editModel = editModel
    self.maxCallsPerTurn = maxCallsPerTurn
  }

  private enum CodingKeys: String, CodingKey {
    case model, editModel, maxCallsPerTurn
  }

  public func encode(to encoder: Encoder) throws {
    var container = encoder.container(keyedBy: CodingKeys.self)
    try container.encode(model, forKey: .model)
    try container.encode(editModel, forKey: .editModel)
    try container.encode(maxCallsPerTurn, forKey: .maxCallsPerTurn)
  }
}

public struct ImageGenerationTestInput: Encodable, Sendable {
  public enum Mode: String, Codable, Sendable { case generate, edit }
  public let providerId: String
  public let modelId: String
  public let mode: Mode

  public init(model: ImageModelRef, mode: Mode) {
    providerId = model.providerId
    modelId = model.modelId
    self.mode = mode
  }

  public static let path = ImageGenerationSettings.path + "/test"
  public static let testTimeout: TimeInterval = 135
}

public struct ImageGenerationTestResult: Codable, Sendable {
  public let ok: Bool
  public let message: String
  public let durationMs: Int
}
