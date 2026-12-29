import UIKit

final class UsageScreen: LiveSettings {
  struct History: Decodable {
    let scanning: Bool
    let summary, unit, tokens, chats, status: String
    let charts: [Trend]
    let providers, models, days: [WorkLine]
  }
  struct Trend: Decodable {
    struct Slot: Decodable {
      let tokens: Double
      let sentence: String
    }
    let title: String
    let slots: [Slot]
  }
  private var showLeft: Bool {
    get { workPreferences.map { $0.limitDisplay == "remaining" } ?? UserDefaults.standard.bool(forKey: "usage.showLeft") }
    set { UserDefaults.standard.set(newValue, forKey: "usage.showLeft") }
  }
  private var plots: [TokenPlot] = []
  let periods = [
    ("7d", "7 days"), ("30d", "30 days"), ("90d", "90 days"), ("365d", "365 days"),
    ("all", "All time"),
  ]
  var range = "30d"
  var history: History?
  private var showsDetails = false
  private var limits: [PlanLimits] = []
  private var limitsVersion = 0
  /// Only a page that never had any says that it is looking for them.
  private var asked = false
  var refreshHistory = false
  var issue: String?
  private var counting: Task<Void, Never>?
  private var watching: Task<Void, Never>?

  /// The limits come first and by themselves: counting tokens reads every saved chat, and one
  /// slow agent must not hold up the percentages of the others.
  override func read() async throws {
    title = "Usage"
    let now = refreshHistory || collectionView.refreshControl?.isRefreshing == true
    count(refresh: refreshHistory)
    refreshHistory = false
    if now { await showLimits(now: true) } else { Task { await showLimits() } }
  }

  private func showLimits(now: Bool = false) async {
    _ = try? await model.request(["type": "limits.show", "now": now])
    asked = true
    reload()
  }

  private func count(refresh: Bool) {
    counting?.cancel()
    counting = Task { [weak self] in
      var refresh = refresh
      while let self, !Task.isCancelled {
        let range = range
        do {
          let next = try await fetch(History.self, "history", ["range": range, "refresh": refresh])
          guard !Task.isCancelled, range == self.range else { return }
          history = next
          plots = next.charts.map { TokenPlot(trend: $0) }
          issue = nil
        } catch {
          guard !Task.isCancelled else { return }
          history = nil
          issue = error.localizedDescription
        }
        refresh = false
        reload()
        guard history?.scanning == true else { return }
        try? await Task.sleep(for: .seconds(4))
      }
    }
  }

  /// A page left open stays true: the computer reads again only what is old.
  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    watching?.cancel()
    watching = Task { [weak self] in
      while !Task.isCancelled {
        try? await Task.sleep(for: .seconds(60))
        guard !Task.isCancelled, let self else { return }
        if live { await showLimits() }
      }
    }
  }

  override func viewDidDisappear(_ animated: Bool) {
    super.viewDidDisappear(animated)
    watching?.cancel()
    counting?.cancel()
  }

  override func updateProperties() {
    super.updateProperties()
    let next = model.planLimits.filter(\.offered)
    guard next != limits else { return }
    limits = next
    limitsVersion += 1
    reload()
  }
  private func displayRow() -> Row {
    row("display", "Show plan limits as", value: showLeft ? "Left" : "Used", disclosure: true) { [weak self] in
        guard let self else { return }
        choose("Show Plan Limits As", [("used", "Used"), ("left", "Left")], showLeft ? "left" : "used") { [weak self] choice in
          if self?.workPreferences != nil {
            self?.change("preference", ["field": "limitDisplay", "value": choice == "left" ? "remaining" : "used"])
            return
          }
          self?.showLeft = choice == "left"
          self?.reload()
        }
      }
  }

  private func planSection() -> Section {
    var rows: [Row] = []
    // One without plan limits is left out; one whose limits could not be read says so.
    for plan in limits where !plan.windows.isEmpty || plan.note != nil {
      let id = "plan" + plan.id
      let version = String(limitsVersion) + String(showLeft) + traitCollection.preferredContentSizeCategory.rawValue
      rows.append(Row(id: id, key: version, configure: { [weak self] cell, traits in
        guard let self else { return }
        cell.accessibilityValue = ([plan.note] + plan.windows.map { $0.sentence })
          .compactMap { $0 }.joined(separator: " ")
        cell.contentConfiguration = EmbeddedConfiguration(view: self.planView(plan, traits),
          insets: .init(top: 12, leading: 20, bottom: 14, trailing: 20))
      }))
    }
    if rows.isEmpty {
      rows.append(noteRow("none", !asked || limits.contains(where: \.reading) ? "Reading plan limits…" : "No plan limits available."))
    }
    return Section(id: "limits", header: "Plan limits", rows: rows)
  }

  private func planView(_ plan: PlanLimits, _ traits: UITraitCollection) -> UIView {
    func label(_ text: String, _ style: UIFont.TextStyle, _ color: UIColor = .label) -> UILabel {
      let label = UILabel()
      label.font = .app(style, traits: traits)
      label.numberOfLines = 0
      label.text = text
      label.textColor = color
      return label
    }
    let logo = ProviderMarkView()
    logo.tintColor = .label
    logo.mark = plan.mark
    NSLayoutConstraint.activate([
      logo.widthAnchor.constraint(equalToConstant: 18), logo.heightAnchor.constraint(equalToConstant: 18),
    ])
    let heading = UIStackView(arrangedSubviews: [logo, label(plan.title, .headline)])
    heading.spacing = 9
    heading.alignment = .center
    let column = UIStackView(arrangedSubviews: [heading])
    column.axis = .vertical
    column.spacing = 10
    if let note = plan.note { column.addArrangedSubview(label(note, .footnote, .workVerb)) }
    for item in plan.windows {
      let date = item.resetsAt.map { Date(timeIntervalSince1970: $0 / 1000) }
      let elapsed = date.map { $0 <= Date() } ?? false
      let remaining = item.fraction.map { used in 100 - (used >= 1 ? 100 : min(99, Int((100 * used).rounded()))) }
      let display = showLeft ? remaining.map { "\($0)% left" } ?? item.value : item.value
      // Its window started over since the last reading, and the new one is on its way.
      let value = label(elapsed ? (plan.reading ? "Updating…" : "Unknown") : display, .subheadline)
      value.setContentHuggingPriority(.required, for: .horizontal)
      value.setContentCompressionResistancePriority(.required, for: .horizontal)
      value.font = value.font.monospacedDigits
      let top = UIStackView(arrangedSubviews: [label(item.label, .subheadline), value])
      top.spacing = 8
      let large = traits.preferredContentSizeCategory.isAccessibilityCategory
      top.axis = large ? .vertical : .horizontal
      value.textAlignment = large ? .natural : .right
      if !large {
        value.widthAnchor.constraint(greaterThanOrEqualToConstant: 48).isActive = true
      }
      if let date {
        let when = date.appTime
        let reset = label(elapsed ? (plan.reading ? "" : "Refresh to update") : "Resets " + when, .footnote, .workVerb)
        reset.textAlignment = large ? .natural : .right
        if !large {
          // A time in two lines makes one row taller than the rest; the window's name can give way.
          reset.numberOfLines = 1
          reset.setContentCompressionResistancePriority(.init(760), for: .horizontal)
        }
        top.insertArrangedSubview(reset, at: 1)
      }
      let group = UIStackView(arrangedSubviews: [top])
      group.axis = .vertical
      group.spacing = 5
      group.isAccessibilityElement = true
      group.accessibilityLabel = showLeft && !elapsed ? item.label + ". " + display + ". " + item.sentence : elapsed ? item.label + ". Reset passed. Refresh to update." : item.sentence
      if let fraction = item.fraction {
        let meter = UIProgressView(progressViewStyle: .default)
        meter.progress = elapsed ? 0 : Float(showLeft ? 1 - fraction : fraction)
        meter.progressTintColor = fraction >= 0.9 ? .systemOrange : .label
        group.addArrangedSubview(meter)
      }
      column.addArrangedSubview(group)
    }
    return column
  }

  private func total(_ id: String, _ label: String, _ value: String) -> Row {
    Row(id: id, key: value, configure: { cell, traits in
      var content = UIListContentConfiguration.valueCell()
      content.text = label
      content.textProperties.font = .app(.body, traits: traits)
      content.secondaryText = value
      content.secondaryTextProperties.font = UIFont.app(.title2, weight: .semibold, traits: traits).monospacedDigits
      content.secondaryTextProperties.color = .label
      content.secondaryTextProperties.numberOfLines = 0
      cell.contentConfiguration = content
    })
  }

  override func content() -> [Section] {
    func lines(_ id: String, _ label: String, _ items: [WorkLine]) -> Section {
      Section(
        id: id, header: label,
        rows: items.enumerated().map { i, item in line(id + String(i), item.title, item.detail) })
    }
    var blocks = [
      planSection(),
      Section(
        id: "range", header: "History",
        rows: [
          row("period", "Period", value: periods.first { $0.0 == range }?.1, disclosure: true) {
            [weak self] in
            guard let self else { return }
            choose("Period", periods, range) { [weak self] in
              self?.range = $0
              self?.history = nil
            }
          },
        ]),
    ]
    if let issue { blocks.append(Section(id: "problem", rows: [noteRow("issue", issue)])) }
    else if history == nil { blocks.append(Section(id: "counting", rows: [noteRow("counting", "Counting tokens…")])) }
    if let history {
      for (i, plot) in plots.enumerated() where !plot.trend.slots.isEmpty {
        let id = "plot" + String(i)
        blocks.append(
          Section(
            id: id, header: plot.trend.title + " · " + history.unit,
            rows: [
              viewRow(
                id, plot, insets: .init(top: 10, leading: 20, bottom: 10, trailing: 20),
                version: plot.version)
            ]))
      }
      var totals = [
        total("tokens", "Tokens", history.tokens),
        total("chats", "Chats", history.chats),
      ]
      if !history.status.isEmpty { totals.append(noteRow("status", history.status)) }
      totals.append(buttonRow("details", showsDetails ? "Hide Details" : "Show Details") { [weak self] in
        self?.showsDetails.toggle()
        self?.reload()
      })
      if showsDetails { totals.append(noteRow("summary", history.summary)) }
      blocks.append(Section(id: "summary",
        footer: showsDetails ? "Estimates use public prices. Your plan and bill can differ." : nil,
        rows: totals))
      if showsDetails {
        let missing = limits.filter { $0.windows.isEmpty && $0.note == nil }.map(\.title)
        if !missing.isEmpty {
          blocks.append(Section(id: "missing", header: "No limits reported", rows: [noteRow("missing", missing.joined(separator: ", "))]))
        }
      }
      if showsDetails && !history.providers.isEmpty { blocks.append(lines("agents", "Agents", history.providers)) }
      if showsDetails && !history.models.isEmpty { blocks.append(lines("models", "Models", history.models)) }
      if showsDetails && !history.days.isEmpty { blocks.append(lines("days", "Over time", history.days)) }
    }
    blocks.append(Section(id: "preferences", header: "Options", rows: [
      displayRow(),
          row("refresh", "Refresh", icon: "refresh") { [weak self] in
            self?.refreshHistory = true
            self?.refresh()
          },
    ]))
    if workPreferences != nil && history?.scanning != true {
      blocks.append(Section(id: "rebuild", footer: "Reads saved chats again. This can take a while.", rows: [
        row("rebuild", "Count Again", icon: "history") { [weak self] in
          self?.change("rebuild", [:]) { [weak self] _ in self?.refreshHistory = true }
        }
      ]))
    }
    return blocks
  }
}

/// Oldest on the left. A tap or a VoiceOver adjustment reads the same interval.
private final class TokenPlot: UIView {
  let trend: UsageScreen.Trend
  let version = UUID().uuidString
  private let caption = UILabel()
  private var selection: Int = 0

  init(trend: UsageScreen.Trend) {
    self.trend = trend
    super.init(frame: .zero)
    isOpaque = false
    isAccessibilityElement = true
    accessibilityLabel = trend.title
    accessibilityTraits = [.adjustable]
    caption.textColor = .workVerb
    caption.numberOfLines = 0
    caption.font = .app(.footnote, traits: traitCollection)
    caption.adjustsFontForContentSizeCategory = true
    caption.translatesAutoresizingMaskIntoConstraints = false
    addSubview(caption)
    NSLayoutConstraint.activate([
      caption.topAnchor.constraint(equalTo: topAnchor, constant: 92),
      caption.leadingAnchor.constraint(equalTo: leadingAnchor),
      caption.trailingAnchor.constraint(equalTo: trailingAnchor),
      caption.bottomAnchor.constraint(equalTo: bottomAnchor),
    ])
    addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(pick(_:))))
    select(trend.slots.count - 1)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  @objc private func pick(_ tap: UITapGestureRecognizer) {
    select(Int(tap.location(in: self).x / max(1, bounds.width) * CGFloat(trend.slots.count)))
  }
  override func accessibilityIncrement() { select(selection + 1) }
  override func accessibilityDecrement() { select(selection - 1) }
  private func select(_ index: Int) {
    guard trend.slots.indices.contains(index) else { return }
    selection = index
    caption.text = trend.slots[index].sentence
    accessibilityValue = caption.text
    setNeedsDisplay()
  }

  override func draw(_ rect: CGRect) {
    guard !trend.slots.isEmpty else { return }
    let peak = max(1, trend.slots.map(\.tokens).max() ?? 1)
    let stride = bounds.width / CGFloat(trend.slots.count)
    for (i, slot) in trend.slots.enumerated() {
      let height = max(1, CGFloat(slot.tokens / peak) * 80)
      let width = min(28, stride * 0.78)
      let box = CGRect(
        x: (CGFloat(i) + 0.5) * stride - width / 2, y: 82 - height, width: width, height: height)
      UIColor.label.withAlphaComponent(selection == i ? 1 : 0.64).setFill()
      UIBezierPath(roundedRect: box, cornerRadius: min(width / 3, 3)).fill()
    }
  }
}
