import Foundation

enum AppLanguage: String {
  case system = "system"
  case english = "en-US"
  case simplifiedChinese = "zh-CN"

  static let preferenceKey = "language"
  static let `default` = AppLanguage.system

  var locale: Locale {
    switch self {
    case .system: Locale(identifier: Bundle.main.preferredLocalizations.first ?? "en")
    case .english: Locale(identifier: "en")
    case .simplifiedChinese: Locale(identifier: "zh-Hans")
    }
  }

  var formattingLocale: Locale {
    switch self {
    case .system: .autoupdatingCurrent
    case .english, .simplifiedChinese: Locale(identifier: rawValue)
    }
  }

  static func normalized(_ value: String?) -> AppLanguage {
    switch value?.replacingOccurrences(of: "_", with: "-").lowercased() {
    case "en", "en-us": .english
    case "zh", "zh-cn", "zh-hans", "zh-hans-cn": .simplifiedChinese
    default: .system
    }
  }

  static var current: AppLanguage {
    #if SHARE_EXTENSION
      return .system
    #else
      return normalized(UserDefaults.standard.string(forKey: preferenceKey))
    #endif
  }
}

enum L10n {
  static func text(_ resource: LocalizedStringResource, language: AppLanguage = .current) -> String {
    var resource = resource
    resource.locale = language.locale
    return String(localized: resource)
  }
}
