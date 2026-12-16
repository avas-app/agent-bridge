// The matching of src/adapters/network/match.ts.
#if DEBUG
import Foundation

private let matchKeys = ["url", "path", "method", "body", "graphql"]
private let needMatch = "A mock needs a match: a URL substring or { url?, path?, method?, body?, graphql? } with one of url, path, body or graphql"

struct MockMatcher: Sendable {
    var method: String?
    private var urlTest: (@Sendable (String) -> Bool)?
    private var pathRegex: NSRegularExpression?
    private var body: JSON?
    private var graphql: String?
    /// The match in words.
    var words: String
    var needsBody: Bool { body != nil || graphql != nil }

    init(_ json: JSON) throws {
        let spec: [String: JSON]
        if let text = json.stringValue { spec = ["url": .string(text)] }
        else if let object = json.objectValue { spec = object }
        else { throw ToolError(needMatch) }
        let unknown = spec.keys.filter { !matchKeys.contains($0) }.sorted()
        if !unknown.isEmpty {
            throw ToolError("Unknown match key \(unknown.map { JSON.string($0).text }.joined(separator: ", ")); the keys are \(matchKeys.joined(separator: ", "))")
        }
        if ["url", "path", "body", "graphql"].allSatisfy({ spec[$0] == nil }) { throw ToolError(needMatch) }

        if let m = spec["method"] {
            guard let text = m.stringValue else { throw ToolError("method must be a string such as \"POST\"") }
            method = text.uppercased()
        }
        var parts = [method ?? "any method"]
        if let url = spec["url"] {
            if let text = url.stringValue {
                urlTest = { $0.contains(text) }
                parts.append("URL containing \(JSON.string(text).text)")
            } else if let source = url["regex"]?.stringValue {
                var options: NSRegularExpression.Options = []
                let flags = url["flags"]?.stringValue ?? ""
                if flags.contains("i") { options.insert(.caseInsensitive) }
                if flags.contains("m") { options.insert(.anchorsMatchLines) }
                if flags.contains("s") { options.insert(.dotMatchesLineSeparators) }
                guard let regex = try? NSRegularExpression(pattern: source, options: options) else {
                    throw ToolError("url.regex is not a valid regular expression: \(source)")
                }
                urlTest = { regex.firstMatch(in: $0, range: NSRange($0.startIndex..., in: $0)) != nil }
                parts.append("URL matching /\(source)/\(flags)")
            } else { throw ToolError("url must be a string, or { regex, flags? }") }
        }
        if let path = spec["path"] {
            guard let text = path.stringValue, text.hasPrefix("/") else {
                throw ToolError("path is just the path, starting with \"/\", e.g. \"/orders/:id\"; use url to pin a host")
            }
            if text.contains("?") || text.contains("#") { throw ToolError("path has no query or hash; the query is ignored, use url to match it") }
            if text.contains(where: \.isWhitespace) { throw ToolError("path has no spaces; write a space as %20") }
            pathRegex = try Self.compile(path: text)
            parts.append("path \(text) (whole path, any host)")
        }
        if let b = spec["body"] {
            let empty = b.objectValue?.isEmpty ?? b.arrayValue?.isEmpty ?? true
            guard b.objectValue != nil || b.arrayValue != nil, !empty else {
                throw ToolError("body must be a non-empty JSON object or an array to look for in the request body")
            }
            body = b
            parts.append("JSON body containing \(b.text)")
        }
        if let g = spec["graphql"] {
            guard let name = g.stringValue, !name.isEmpty else { throw ToolError("graphql must be an operation name such as \"GetUser\"") }
            graphql = name
            parts.append("GraphQL operation \(JSON.string(name).text)")
        }
        words = parts.joined(separator: ", ")
    }

    private static func compile(path: String) throws -> NSRegularExpression {
        var path = path
        while path.count > 1, path.hasSuffix("/") { path.removeLast() }
        var out = path == "/" ? "" : path
        var pattern = ""
        let chars = Array(out)
        var i = 0
        while i < chars.count {
            if chars[i] == "*" { pattern += "([^?#]*)"; i += 1; continue }
            if chars[i] == "/", i + 1 < chars.count, chars[i + 1] == ":" {
                var j = i + 2
                while j < chars.count, chars[j].isLetter || chars[j].isNumber || chars[j] == "_" { j += 1 }
                if j > i + 2, j == chars.count || chars[j] == "/" {
                    pattern += "/([^/?#]+)"
                    i = j
                    continue
                }
            }
            pattern += NSRegularExpression.escapedPattern(for: String(chars[i]))
            i += 1
        }
        out = "^(?:[a-z][a-z0-9+.-]*://[^/?#]*)?\(pattern)/?(?:[?#].*)?$"
        return try NSRegularExpression(pattern: out, options: .caseInsensitive)
    }

    /// Method and URL only.
    func test(method requestMethod: String, url: String) -> Bool {
        if let method, method != requestMethod.uppercased() { return false }
        if let urlTest, !urlTest(url) { return false }
        if let pathRegex {
            let decoded = url.removingPercentEncoding ?? url
            let hit = { (text: String) in pathRegex.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) != nil }
            if !hit(url) && !hit(decoded) { return false }
        }
        return true
    }

    func testBody(url: String, body data: Data?) -> Bool {
        let json = data.flatMap { try? JSONDecoder().decode(JSON.self, from: $0) }
        if let body {
            guard let json, Self.subset(body, json) else { return false }
        }
        if let graphql {
            var name = json?["operationName"]?.stringValue
            if name == nil, let query = URLComponents(string: url)?.queryItems?.first(where: { $0.name == "operationName" }) { name = query.value }
            if name != graphql { return false }
        }
        return true
    }

    /// Objects match key by key (extra keys are fine), arrays by length and position, the rest by equality.
    static func subset(_ spec: JSON, _ actual: JSON) -> Bool {
        switch spec {
        case .array(let items):
            guard case .array(let other) = actual, other.count == items.count else { return false }
            return zip(items, other).allSatisfy { subset($0, $1) }
        case .object(let m):
            guard case .object(let other) = actual else { return false }
            return m.allSatisfy { key, value in other[key].map { subset(value, $0) } ?? false }
        default:
            return spec == actual
        }
    }
}
#endif
