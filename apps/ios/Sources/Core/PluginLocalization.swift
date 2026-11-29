import Foundation

struct PluginLocalization {
  private struct Catalog: Decodable {
    let shared: [String: String]
    let plugins: [String: [String: String]]
  }

  private static let catalog: Catalog? = {
    #if SWIFT_PACKAGE
      let bundle = Bundle.module
    #else
      let bundle = Bundle.main
    #endif
    guard let url = bundle.url(forResource: "PluginTranslations", withExtension: "json"),
      let data = try? Data(contentsOf: url)
    else { return nil }
    return try? JSONDecoder().decode(Catalog.self, from: data)
  }()

  let locale: Locale

  func text(_ value: String, pluginKey: String = "") -> String {
    guard AppLanguage.normalized(locale.identifier) == .simplifiedChinese else { return value }
    return Self.catalog?.plugins[pluginKey]?[value] ?? Self.catalog?.shared[value] ?? value
  }

  func field(_ value: JSON, pluginKey: String) -> JSON {
    var display = value
    for key in ["label", "placeholder", "helpText"] {
      if case .string(let source) = value[key] {
        display[key] = .string(text(source, pluginKey: pluginKey))
      }
    }
    return display
  }
}
