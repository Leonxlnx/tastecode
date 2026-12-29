import Foundation

/// Cache ranges only. The cell resolves colours when the appearance changes.
enum DiffHighlighter {
  enum Ink { case keyword, literal, number, comment, name }
  final class Marks {
    var tokens: [(NSRange, Ink)] = []
    var changes: [NSRange] = []
  }

  private static let words = try! NSRegularExpression(pattern: #"[\p{L}\p{N}_]+|[^\s]"#)
  private static let keywords = Set("""
    as async await break case catch class const continue default defer do else enum export extends false for
    from func function go guard if implements import in interface let match mod move mut new nil None null
    of package private protocol pub public range return self static struct super switch this throw throws
    true try type typeof undefined var void while yield def elif except finally is lambda not or and pass
    raise with True False fn impl use trait where some any override final weak echo then fi done esac
    select local declare readonly unset exit source include yes no on off
    """.split(whereSeparator: \.isWhitespace).map(String.init))

  private static let scanners: [String: NSRegularExpression] = {
    var result: [String: NSRegularExpression] = [:]
    func add(_ extensions: String, _ comment: String, _ special: String) {
      let pattern = "(" + comment + #")|("(?:\\.|[^"\\])*"?|'(?:\\.|[^'\\])*'?|\x60[^\x60]*\x60?)|(\b(?:0x[\da-fA-F]+|\d+(?:\.\d+)?%?))|("# + special + #")|([\p{L}_$][\p{L}\p{N}_$]*)"#
      let regex = try! NSRegularExpression(pattern: pattern)
      for ext in extensions.split(separator: " ") { result[String(ext)] = regex }
    }
    add("ts tsx js jsx mjs cjs mts cts swift go rs", #"//.*|/\*.*?(?:\*/|$)"#, #"@[\w.]+|\b\w+(?=\()"#)
    add("json jsonc", #"//.*"#, #"(?!)"#)
    add("py pyw sh bash zsh fish yaml yml", "#.*", #"[\w.-]+(?=:)|\$\w+|@\w+"#)
    add("css scss", #"/\*.*?(?:\*/|$)"#, "#[a-fA-F0-9]+|[\\w-]+(?=:)|[.@][\\w-]+")
    add("html htm", "<!--.*?(?:-->|$)", #"</?[\w-]+|[\w-]+(?==)"#)
    add("md mdx markdown", "<!--.*?(?:-->|$)", "^\\s*#+.*|\\*\\*.+?\\*\\*|\\[.*?\\]")
    return result
  }()

  static func scan(_ text: String, ext: String, paired: String?) -> Marks {
    let result = Marks()
    let source = text as NSString
    guard source.length <= 2048 else { return result }
    if let scanner = scanners[ext] {
      scanner.enumerateMatches(in: text, range: NSRange(location: 0, length: source.length)) { match, _, stop in
        guard let match, !Task.isCancelled else { stop.pointee = true; return }
        let range = match.range
        if match.range(at: 1).location != NSNotFound { result.tokens.append((range, .comment)) }
        else if match.range(at: 2).location != NSNotFound { result.tokens.append((range, .literal)) }
        else if match.range(at: 3).location != NSNotFound { result.tokens.append((range, .number)) }
        else if match.range(at: 4).location != NSNotFound { result.tokens.append((range, .name)) }
        else if keywords.contains(source.substring(with: range)) { result.tokens.append((range, .keyword)) }
      }
    }
    guard let paired, !Task.isCancelled, paired.utf8.count <= 2048 else { return result }
    func pieces(_ value: String) -> [NSRange] {
      words.matches(in: value, range: NSRange(location: 0, length: value.utf16.count)).map(\.range)
    }
    let here = pieces(text)
    let there = pieces(paired)
    // Keep the quadratic worst case away from minified source.
    if max(here.count, there.count) <= 128 {
      let diff = here.map(source.substring(with:)).difference(from: there.map((paired as NSString).substring(with:)))
      for case .insert(let offset, _, _) in diff { result.changes.append(here[offset]) }
    }
    return result
  }
}
