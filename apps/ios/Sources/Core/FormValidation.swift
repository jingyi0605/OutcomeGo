import Foundation
import Network

public enum FormValidation {
  private static func isLocalNetworkHost(_ host: String) -> Bool {
    if host.lowercased() == "localhost" { return true }
    let address = host.hasPrefix("[") && host.hasSuffix("]") ? String(host.dropFirst().dropLast()) : host
    if let ipv4 = IPv4Address(address) {
      let octets = [UInt8](ipv4.rawValue)
      return octets[0] == 127 || octets[0] == 10
        || (octets[0] == 172 && (16...31).contains(octets[1]))
        || (octets[0] == 192 && octets[1] == 168)
    }
    if let ipv6 = IPv6Address(address) {
      return ipv6 == IPv6Address.loopback || (ipv6.rawValue[0] & 0xfe) == 0xfc
    }
    return false
  }

  /// An MCP endpoint is a resource URL, not the server base URL. Its query is
  /// significant and must survive validation and saving unchanged.
  public static func endpoint(_ text: String) throws -> String {
    let value = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let parts = URLComponents(string: value),
      ["http", "https"].contains(parts.scheme?.lowercased() ?? ""),
      let host = parts.host, !host.isEmpty, parts.user == nil, parts.password == nil,
      parts.fragment == nil, parts.url != nil
    else { throw APIError(L10n.text("Enter a valid HTTP or HTTPS endpoint without embedded credentials or a fragment.")) }
    return value
  }
  public static func userForm(_ form: JSON, values: [String: JSON]) throws {
    let fields = form["fields"].array
    guard Set(values.keys).isSubset(of: Set(fields.map { $0["id"].string })) else { throw APIError(L10n.text("The form changed. Reload it before submitting.")) }
    for field in fields {
      let value = values[field["id"].string] ?? .null
      let checkbox = field["type"].string == "checkbox"
      if value != .null {
        if checkbox { guard case .bool = value else { throw APIError(L10n.text("Choose a value for \(field["label"].string).")) } }
        else { guard case .string = value else { throw APIError(L10n.text("Enter a value for \(field["label"].string).")) } }
      }
      if field["required"].bool, checkbox ? !value.bool : value.string.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { throw APIError(L10n.text("\(field["label"].string) is required.")) }
      if value.string.count > 20_000 { throw APIError(L10n.text("\(field["label"].string) exceeds the 20,000-character limit.")) }
      if field["type"].string == "select", !value.string.isEmpty, !field["options"].array.contains(where: { $0["value"] == value }) { throw APIError(L10n.text("Choose an available option for \(field["label"].string).")) }
    }
  }
  public static func json(_ text: String, label: String, object: Bool = true) throws -> JSON {
    let result: JSON
    do { result = try JSONDecoder().decode(JSON.self, from: Data(text.utf8)) } catch {
      throw APIError(L10n.text("\(label) must contain valid JSON. Your changes have been kept."))
    }
    if object, case .object = result { return result }
    if !object, case .array = result { return result }
    throw APIError(L10n.text("\(label) must be a JSON \(object ? "object" : "list")."))
  }
  public static func stringMap(_ text: String, label: String) throws -> JSON {
    let result = try json(text, label: label)
    guard
      result.object.values.allSatisfy({
        if case .string = $0 { return true }
        return false
      })
    else {
      throw APIError(L10n.text("Every value in \(label.lowercased()) must be text."))
    }
    return result
  }
  public static func fields(_ fields: [JSON], values: [String: JSON], savedSecrets: [String] = [])
    throws
  {
    for field in fields {
      let key = field["key"].string
      let label = field["label"].string.isEmpty ? key : field["label"].string
      let value = values[key] ?? field["default"]
      let empty =
        value == .null
        || (value.string.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
          && {
            if case .string = value { return true }
            return false
          }())
      if empty {
        if field["required"].bool && !savedSecrets.contains(key) {
          throw APIError(L10n.text("Enter \(label.lowercased())."))
        }
        continue
      }
      if ["number", "integer"].contains(field["type"].string) {
        guard case .number(let number) = value, number.isFinite,
          field["type"].string != "integer" || number.rounded() == number
        else {
          throw APIError(
            "\(label) must be \(field["type"].string == "integer" ? "a whole number" : "a number")."
          )
        }
      }
      if !field["enum"].array.isEmpty, !field["enum"].array.contains(value) {
        throw APIError(L10n.text("Choose one of the available values for \(label.lowercased())."))
      }
      if field["format"].string == "mcp-url" {
        let parsed = try endpoint(value.string)
        guard let url = URLComponents(string: parsed),
          url.scheme?.lowercased() == "https" || isLocalNetworkHost(url.host ?? "")
        else { throw APIError(L10n.text("Use HTTPS for public IP addresses and domain names. HTTP is allowed only for localhost or private-network IP addresses.")) }
        let privateKey = "token|secret|password|authorization|api.?key|cookie|credential|^(code|approval_code|pairing_code|state)$"
        if (url.queryItems ?? []).contains(where: { $0.name.range(of: privateKey, options: [.regularExpression, .caseInsensitive]) != nil }) {
          throw APIError(L10n.text("Use the MCP server URL without credentials or approval codes."))
        }
      }
      if value.string.count > 20_000 {
        throw APIError(L10n.text("\(label) is too long. Use no more than 20,000 characters."))
      }
    }
  }
}
