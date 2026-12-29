import UIKit

/// Rows' heights for the layout, from whoever owns the rows.
@MainActor
protocol TranscriptLayoutSource: AnyObject {
  func row(at index: Int) -> (height: CGFloat, after: CGFloat)
  /// The row held at the top after sending; the layout leaves room under it.
  var pinnedIndex: Int? { get }
  var viewport: CGFloat { get }
}

/// One column of rows at the heights the source gives: no estimates, no self-sizing.
final class TranscriptLayout: UICollectionViewLayout {
  weak var source: TranscriptLayoutSource?
  static let top: CGFloat = 14
  static let bottom: CGFloat = 24
  static let side: CGFloat = 20
  static let spacing: CGFloat = 22

  private var frames: [UICollectionViewLayoutAttributes] = []
  private var height: CGFloat = 0
  /// The frames were worked out when the layout was invalidated, ahead of `prepare`.
  private var placed = false

  override func prepare() {
    super.prepare()
    if placed {
      placed = false
      return
    }
    place()
  }

  /// Rows that changed in place move only themselves and the rows below them;
  /// the list is told how much taller it got, since it does not ask again.
  override func invalidateLayout(with context: UICollectionViewLayoutInvalidationContext) {
    if !context.invalidateEverything, !context.invalidateDataSourceCounts, let paths = context.invalidatedItemIndexPaths, let first = paths.map(\.item).min() {
      let old = height
      place(from: first)
      placed = true
      context.contentSizeAdjustment = CGSize(width: 0, height: height - old)
    } else {
      placed = false
    }
    super.invalidateLayout(with: context)
  }

  private func place(from first: Int = 0) {
    guard let collectionView, let source, collectionView.numberOfSections > 0 else {
      frames.removeAll(keepingCapacity: true)
      height = 0
      return
    }
    let count = collectionView.numberOfItems(inSection: 0)
    let width = max(0, collectionView.bounds.width - Self.side * 2)
    let start = first < count && count == frames.count && frames.first?.frame.width == width ? first : 0
    var y = start == 0 ? Self.top : frames[start].frame.minY
    if start == 0 { frames.removeAll(keepingCapacity: true) }
    else { frames.removeSubrange(start...) }
    for index in start..<count {
      let row = source.row(at: index)
      let attributes = UICollectionViewLayoutAttributes(forCellWith: IndexPath(item: index, section: 0))
      attributes.frame = CGRect(x: Self.side, y: y, width: width, height: row.height)
      frames.append(attributes)
      y += row.height
      if index < count - 1 { y += Self.spacing + row.after }
    }
    y += Self.bottom
    if let pinned = source.pinnedIndex, pinned < frames.count {
      // Room under a pinned message's turn, so it can reach the top while the reply is short.
      y += max(0, source.viewport - (y - frames[pinned].frame.minY))
    }
    height = y
  }

  override var collectionViewContentSize: CGSize {
    CGSize(width: collectionView?.bounds.width ?? 0, height: height)
  }

  private func firstIndex(at y: CGFloat) -> Int {
    var low = 0
    var high = frames.count
    while low < high {
      let mid = (low + high) / 2
      if frames[mid].frame.maxY < y { low = mid + 1 } else { high = mid }
    }
    return low
  }

  func firstRow(at y: CGFloat) -> UICollectionViewLayoutAttributes? {
    let index = firstIndex(at: y.nextUp)
    return index < frames.count ? frames[index] : nil
  }

  override func layoutAttributesForElements(in rect: CGRect) -> [UICollectionViewLayoutAttributes]? {
    var result: [UICollectionViewLayoutAttributes] = []
    var index = firstIndex(at: rect.minY)
    while index < frames.count, frames[index].frame.minY <= rect.maxY {
      result.append(frames[index])
      index += 1
    }
    return result
  }

  override func layoutAttributesForItem(at indexPath: IndexPath) -> UICollectionViewLayoutAttributes? {
    indexPath.item < frames.count ? frames[indexPath.item] : nil
  }

  override func shouldInvalidateLayout(forBoundsChange newBounds: CGRect) -> Bool {
    newBounds.width != collectionView?.bounds.width
  }
}

/// The conversation, newest at the bottom: rows are laid out off the main
/// thread at their exact height, and a streaming reply redraws only the
/// block that grew. It follows the reply while you are at the bottom, holds
/// still while you read further up, and pins what you just sent to the top.
@MainActor
final class TranscriptController: UIViewController, UICollectionViewDelegate, TranscriptLayoutSource,
  TranscriptContext, UIGestureRecognizerDelegate
{
  var onDraft: ((String) -> Void)?
  var firstPage: (() -> Void)?
  private var waiting: [WaitingBubble] = []
  private let visuals = VisualReplies()

  func selectVisual(_ key: String, index: Int, selection: Int?) {
    guard let row = store.rows[key] else { return }
    let prefix = "visual:\(index):"
    row.openRuns = row.openRuns.filter { !$0.hasPrefix(prefix) }
    if let selection { row.openRuns.insert(prefix + String(selection)) }
    moveFold(key)
  }

  func visualContext(_ key: String, index: Int, layout: VisualLayout) -> VisualContext {
    visuals.context(key, index: index, layout: layout, store: store, controller: self)
  }
  private var displayedQueue: [QueuedView] = []
  private var changing = Set<String>()
  var onQuote: ((String) -> Void)?
  var onImageReply: ((UIImage, String?) -> Void)?
  private lazy var replyPan = UIPanGestureRecognizer(target: self, action: #selector(replyDragged))
  private var replyText: String?
  private var replyKey: String?
  private let newDot = UIView()
  private var lastSeen: Double?

  private enum Special {
    static let older = "§older"
    static let working = "§working"
    static let plan = "§plan"
    static let placeholder = "§placeholder"
  }

  private struct Anchor {
    let key: String?
    let offset: CGFloat
    let bottom: Bool
    var progress: CGFloat?
  }

  private let model: AppModel
  private let store: ThreadStore
  private let flow = TranscriptLayout()
  private var collectionView: UICollectionView!
  private var dataSource: UICollectionViewDiffableDataSource<Int, String>!
  private let topFade = EdgeFadeView(edge: .top)
  private let bottomFade = EdgeFadeView(edge: .bottom)
  private let jumpButton = UIButton(configuration: .glass())

  private var layouts: [String: RowLayout] = [:]
  private var items: [String] = []
  private(set) var style: TranscriptStyle
  private var width: CGFloat = 0
  private var scale: CGFloat = 3
  private let queue = DispatchQueue(label: "tastecode.transcript.layout", qos: .userInitiated)
  private var laying = false
  private var dirty: Set<String> = []
  private var dirtyAll = true
  private var metaDirty = true
  private var folding = false

  /// The first live rows open at the unread boundary when this phone has one.
  private var placed = false
  private var atBottom = true
  /// After sending, the new message is held at the top with its reply below, as on the desktop.
  private var pinned: String?
  private var awaitingPin = false
  private var pinScroll = false
  private var scrollingToPin = false
  private var jumpToken: Int
  private var askedForOlder = false
  private var loadingImages: Set<String> = []
  /// Where the text ahead of the reader was last drawn from.
  private var prefetchedAt = CGFloat.nan
  /// What each extra row (older history, working, plan, placeholder) was last built from.
  private var extras: [String: ThreadMetaView] = [:]

  init(model: AppModel, store: ThreadStore, jumpToken: Int) {
    self.model = model
    self.store = store
    lastSeen = model.chats.chats.first(where: { $0.id == store.id })?.unread == true
      ? model.seenChats[store.id] : nil
    self.jumpToken = jumpToken
    style = TranscriptStyle(traits: UITraitCollection.current)
    super.init(nibName: nil, bundle: nil)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  override func viewDidLoad() {
    super.viewDidLoad()
    waiting = WaitingBubble.rows(store)
    NotificationCenter.default.addObserver(self, selector: #selector(waitingChanged), name: PhoneQueue.changed, object: nil)
    flow.source = self
    collectionView = UICollectionView(frame: view.bounds, collectionViewLayout: flow)
    collectionView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    collectionView.backgroundColor = .clear
    collectionView.contentInsetAdjustmentBehavior = .always
    collectionView.keyboardDismissMode = .interactive
    collectionView.alwaysBounceVertical = true
    collectionView.delegate = self
    // The title bar fades the messages under it rather than cutting them off.
    collectionView.topEdgeEffect.isHidden = true
    for type in [
      AssistantCell.self, UserCell.self, StepsCell.self, FilesCell.self, NoticeCell.self, ErrorCell.self,
      PlanCell.self, OlderCell.self, PlaceholderCell.self,
    ] as [TranscriptCell.Type] {
      collectionView.register(type, forCellWithReuseIdentifier: String(describing: type))
    }
    dataSource = UICollectionViewDiffableDataSource(collectionView: collectionView) {
      [unowned self] collectionView, indexPath, key in
      let layout = self.layouts[key] ?? RowLayout(content: .older(loading: false), height: 0)
      let cell =
        collectionView.dequeueReusableCell(withReuseIdentifier: Self.reuse(layout), for: indexPath) as! TranscriptCell
      cell.key = key
      cell.context = self
      cell.apply(layout, animated: false)
      return cell
    }
    view.addSubview(collectionView)
    replyPan.delegate = self
    replyPan.maximumNumberOfTouches = 1
    collectionView.addGestureRecognizer(replyPan)
    collectionView.panGestureRecognizer.require(toFail: replyPan)
    if let edge = navigationController?.interactivePopGestureRecognizer { replyPan.require(toFail: edge) }
    view.addSubview(topFade)
    view.addSubview(bottomFade)

    var jump = UIButton.Configuration.glass()
    jump.image = Tabler.image("arrow-down", size: 18)
    jump.cornerStyle = .capsule
    jumpButton.configuration = jump
    jumpButton.accessibilityLabel = "Scroll to the newest message"
    jumpButton.addTarget(self, action: #selector(jumpToBottom), for: .touchUpInside)
    jumpButton.alpha = 0
    jumpButton.transform = CGAffineTransform(scaleX: 0.6, y: 0.6)
    jumpButton.isPointerInteractionEnabled = true
    view.addSubview(jumpButton)
    newDot.backgroundColor = .label
    newDot.layer.cornerRadius = 5
    newDot.frame = CGRect(x: 33, y: 1, width: 10, height: 10)
    newDot.isUserInteractionEnabled = false
    newDot.isHidden = true
    jumpButton.addSubview(newDot)

    store.onChange = { [weak self] change in self?.storeChanged(change) }
    registerForTraitChanges([
      UITraitPreferredContentSizeCategory.self, UITraitLegibilityWeight.self, FontDesignTrait.self,
    ]) { (controller: TranscriptController, _: UITraitCollection) in
      controller.style = TranscriptStyle(traits: controller.traitCollection)
      controller.dirtyAll = true
      controller.schedule()
    }
  }

  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    topFade.frame = CGRect(x: 0, y: 0, width: view.bounds.width, height: view.safeAreaInsets.top + 36)
    // From a little above the composer down to the screen's edge.
    let bottom = collectionView.adjustedContentInset.bottom + 20
    bottomFade.frame = CGRect(x: 0, y: view.bounds.height - bottom, width: view.bounds.width, height: bottom)
    jumpButton.bounds = CGRect(x: 0, y: 0, width: 44, height: 44)
    jumpButton.center = CGPoint(
      x: view.bounds.midX, y: view.bounds.height - collectionView.adjustedContentInset.bottom - 30)
    scale = max(traitCollection.displayScale, 1)
    if style.key != TranscriptStyle.key(traitCollection) {
      // Built before the screen knew its type; the rows are laid out again in it.
      style = TranscriptStyle(traits: traitCollection)
      dirtyAll = true
    }
    let next = max(0, collectionView.bounds.width - TranscriptLayout.side * 2)
    if next > 0, next != width {
      width = next
      dirtyAll = true
    }
    schedule()
  }

  private static func reuse(_ layout: RowLayout) -> String {
    switch layout.content {
    case .assistant: return "AssistantCell"
    case .user: return "UserCell"
    case .steps: return "StepsCell"
    case .files: return "FilesCell"
    case .notice: return "NoticeCell"
    case .error: return "ErrorCell"
    case .plan: return "PlanCell"
    case .older: return "OlderCell"
    case .placeholder: return "PlaceholderCell"
    }
  }

  // MARK: Sent messages

  func jump(_ token: Int) {
    guard token != jumpToken else { return }
    jumpToken = token
    // The message just sent arrives as a new row; it is pinned when it does.
    awaitingPin = true
    Task { [weak self] in
      try? await Task.sleep(for: .seconds(4))
      self?.awaitingPin = false
    }
  }

  func bottomBar(_ height: CGFloat) {
    guard isViewLoaded, collectionView.contentInset.bottom != height else { return }
    let follow = !placed || atBottom
    collectionView.contentInset.bottom = height
    collectionView.verticalScrollIndicatorInsets.bottom = height
    view.setNeedsLayout()
    view.layoutIfNeeded()
    if follow && placed && pinned == nil {
      collectionView.contentOffset.y = maxOffset
    }
  }

  @objc private func jumpToBottom() {
    pinned = nil
    flow.invalidateLayout()
    collectionView.layoutIfNeeded()
    collectionView.setContentOffset(CGPoint(x: 0, y: maxOffset), animated: !UIAccessibility.isReduceMotionEnabled)
  }

  // MARK: Layout pipeline

  private func storeChanged(_ change: ThreadChange) {
    dirty.formUnion(change.rows)
    if change.metaChanged || change.reset { refreshWorkControls() }
    if change.orderChanged || change.reset {
      bodies = bodies.filter { store.rows[$0.key] != nil }
    }
    if change.metaChanged, lastRunning != store.meta?.running || lastAction != store.meta?.turnAction {
      lastAction = store.meta?.turnAction
      lastRunning = store.meta?.running
      for key in store.order where store.rows[key]?.row.kind == .files { dirty.insert(key) }
    }
    if change.reset || change.orderChanged || (change.metaChanged && (store.meta?.queue ?? []) != displayedQueue) {
      displayedQueue = store.meta?.queue ?? []
      let next = WaitingBubble.rows(store)
      if waiting != next { waiting = next; metaDirty = true }
    }
    if change.reset { dirtyAll = true }
    if change.orderChanged || change.metaChanged { metaDirty = true }
    if change.folding { folding = true }
    schedule()
  }

  /// Lays out what changed on the layout queue, one batch at a time; changes
  /// that arrive meanwhile wait for the next batch, so a fast stream coalesces.
  private func schedule() {
    // Held while a context menu has a row lifted; the batch runs once it is back.
    guard isViewLoaded, width > 0, !laying, !menuShown else { return }
    guard dirtyAll || !dirty.isEmpty || metaDirty else { return }
    let keys = dirtyAll ? Set(store.order) : dirty
    let rowsOnly = !dirtyAll && !metaDirty
    let everything = dirtyAll
    dirty.removeAll()
    dirtyAll = false
    metaDirty = false
    let animate = folding
    folding = false
    // The global connection banner already describes the saved copy.
    let order = store.order.last == "§saved" ? Array(store.order.dropLast()) : store.order
    let meta = store.meta
    var inputs: [(String, RowView, RowUI)] = []
    for key in keys {
      guard let row = store.rows[key] else { continue }
      inputs.append((key, row.row, RowUI(bodies: bodies[key] ?? [:], expanded: row.expanded, openRuns: row.openRuns)))
    }
    let pending = waiting
    if !rowsOnly {
      for bubble in pending where everything || layouts[bubble.id]?.waiting != bubble || keys.contains(bubble.id) {
        inputs.append((bubble.id, RowView(key: bubble.id, kind: .user, text: bubble.text, attachments: bubble.paths), RowUI(whole: true)))
      }
    }
    guard !inputs.isEmpty else {
      finish([:], inputs: [], order: order, meta: meta, animate: animate, everything: everything, rowsOnly: rowsOnly)
      return
    }
    laying = true
    let width = width
    let style = style
    let images = imageSizes()
    let scale = scale
    queue.async { [weak self] in
      var made: [String: RowLayout] = [:]
      made.reserveCapacity(inputs.count)
      let queued = Dictionary(uniqueKeysWithValues: pending.map { ($0.id, $0) })
      for (key, row, ui) in inputs {
        var layout = RowLayouts.make(row, ui: ui, width: width, style: style, images: images, scale: scale)
        if let bubble = queued[key] {
          layout.waiting = bubble
          layout.after = -10
          if let caption = bubble.caption {
            let stacked = bubble.resume != nil && style.footnote.lineHeight > 22
            let available = max(40, width - (bubble.resume == nil || stacked ? 0 : 100))
            let rect = (caption as NSString).boundingRect(with: CGSize(width: available, height: .greatestFiniteMagnitude),
              options: [.usesLineFragmentOrigin, .usesFontLeading], attributes: [.font: style.footnote], context: nil)
            layout.height += stacked ? ceil(rect.height) + 10 + max(44, ceil(style.footnote.lineHeight) + 8)
              : max(bubble.resume == nil ? 0 : 44, ceil(rect.height) + 10)
          }
        }
        made[key] = layout
      }
      DispatchQueue.main.async {
        guard let self else { return }
        self.laying = false
        if pending != self.waiting {
          self.dirty.formUnion(keys)
          self.metaDirty = true
          self.dirtyAll = self.dirtyAll || everything
        } else if width != self.width || style !== self.style {
          self.dirtyAll = true
        } else {
          self.finish(made, inputs: inputs, order: order, meta: meta, animate: animate, everything: everything, rowsOnly: rowsOnly)
        }
        self.schedule()
      }
    }
  }

  private func finish(
    _ made: [String: RowLayout], inputs: [(String, RowView, RowUI)], order: [String], meta: ThreadMetaView?,
    animate: Bool, everything: Bool, rowsOnly: Bool
  ) {
    var changed: Set<String> = []
    var resized: Set<String> = []
    var delivered: (key: String, top: CGFloat)?
    func put(_ layout: RowLayout, at key: String) {
      if layouts[key]?.waiting != nil, layout.waiting == nil, let old = frame(of: key),
        old.intersects(collectionView.bounds) {
        delivered = (key, old.minY - collectionView.contentOffset.y)
      }
      if layouts[key]?.height != layout.height || layouts[key]?.after != layout.after { resized.insert(key) }
      layouts[key] = layout
      changed.insert(key)
    }
    for (key, _, ui) in inputs {
      guard let layout = made[key] else { continue }
      // A fold opened or shut while this was laid out: its own layout is newer.
      if let row = store.rows[key], RowUI(bodies: bodies[key] ?? [:], expanded: row.expanded, openRuns: row.openRuns) != ui {
        dirty.insert(key)
        continue
      }
      put(layout, at: key)
    }

    var next: [String] = rowsOnly ? items : []
    /// Builds an extra row again only when what it shows changed, so it does
    /// not count as a changed row, and move the list, on every update.
    func extra(_ key: String, _ meta: ThreadMetaView, same: (ThreadMetaView) -> Bool, make: () -> RowLayout) {
      next.append(key)
      if !everything, layouts[key] != nil, let previous = extras[key], same(previous) { return }
      put(make(), at: key)
      extras[key] = meta
    }
    if !rowsOnly {
      if let meta {
        if meta.hasOlder {
          extra(Special.older, meta, same: { $0.loadingOlder == meta.loadingOlder }) {
            RowLayouts.older(loading: meta.loadingOlder)
          }
          if !meta.loadingOlder && order != items.filter({ !$0.hasPrefix("§") }) { askedForOlder = false }
        }
      }
      next.append(contentsOf: order)
      // Only before the first item arrives. The turn itself owns the line from then on.
      if let meta, meta.running, let now = meta.now, now.after == nil,
        !order.reversed().contains(where: { store.rows[$0]?.row.live == true }) {
        extra(Special.working, meta, same: { $0.now == now }) {
          let row = RowView(key: Special.working, kind: .steps, stepStartedAt: now.since, live: true,
            summary: now.words, waiting: meta.waiting)
          return RowLayouts.make(row, ui: RowUI(), width: width, style: style, images: ImageSizes(), scale: scale)
        }
      }
      if let meta {
        if !meta.plan.isEmpty {
          extra(Special.plan, meta, same: { $0.plan == meta.plan }) {
            RowLayouts.plan(meta.plan, width: width, style: style, scale: scale)
          }
        }
        if order.isEmpty && waiting.isEmpty && meta.status != .ready {
          extra(Special.placeholder, meta, same: { $0 == meta }) {
            RowLayouts.placeholder(meta, width: width, style: style, scale: scale)
          }
        }
      }

      next.append(contentsOf: waiting.map(\.id))
      if everything || next != items || !waiting.isEmpty {
        changed.formUnion(visuals.update(store, waiting: waiting.first?.text))
      }
      let lastUser = order.last { store.rows[$0]?.row.kind == .user }
      if awaitingPin, let lastUser, lastUser != pinned, !items.contains(lastUser) {
        awaitingPin = false
        pinned = lastUser
        pinScroll = true
      } else if let current = pinned, !order.contains(current) {
        // The sent message came back from the computer under its own id.
        pinned = lastUser
      }

    }
    let anchor = captureAnchor(reflow: everything)
    if placed, !atBottom, newDot.isHidden, !everything, !animate, let last = order.last,
      changed.contains(last), !pinScroll
    {
      setNewBelow(true)
    }
    if !rowsOnly && next != items {
      let before = items
      var snapshot = NSDiffableDataSourceSnapshot<Int, String>()
      snapshot.appendSections([0])
      snapshot.appendItems(next)
      let existing = Set(before)
      snapshot.reconfigureItems(changed.filter { existing.contains($0) && next.contains($0) })
      items = next
      // The queue push, turn end and next turn can arrive in separate frames.
      // A diff animation keeps deleted cells over their replacements until it
      // finishes. Swap them together and animate only the net movement below.
      dataSource.apply(snapshot, animatingDifferences: false)
    } else {
      var first = Int.max
      for key in changed {
        guard let indexPath = dataSource.indexPath(for: key) else { continue }
        if resized.contains(key) { first = min(first, indexPath.item) }
        guard let cell = collectionView.cellForItem(at: indexPath) as? TranscriptCell, let layout = layouts[key]
        else { continue }
        if cell.reuseIdentifier == Self.reuse(layout) {
          cell.apply(layout, animated: false)
        } else {
          var snapshot = dataSource.snapshot()
          snapshot.reloadItems([key])
          dataSource.apply(snapshot, animatingDifferences: false)
        }
      }
      if first < items.count {
        // Only the rows that changed and those below them move: a streaming
        // reply is the last row, so the list re-places one or two cells.
        let context = UICollectionViewLayoutInvalidationContext()
        context.invalidateItems(at: (first..<items.count).map { IndexPath(item: $0, section: 0) })
        flow.invalidateLayout(with: context)
      }
    }
    collectionView.layoutIfNeeded()
    restore(anchor)
    if let delivered, anchor.bottom, !everything, !collectionView.isTracking, !collectionView.isDecelerating,
      UIView.areAnimationsEnabled, !UIAccessibility.isReduceMotionEnabled, let current = frame(of: delivered.key) {
      let shift = delivered.top - (current.minY - collectionView.contentOffset.y)
      if abs(shift) > 0.5 && abs(shift) < collectionView.bounds.height {
        let slide = CABasicAnimation(keyPath: "position.y")
        slide.isAdditive = true
        slide.fromValue = shift
        slide.toValue = 0
        slide.duration = 0.2
        slide.timingFunction = CAMediaTimingFunction(name: .easeOut)
        collectionView.layer.add(slide, forKey: "queueDelivery")
      }
    }
    atBottom = isAtBottom
    revealVisible()
    prefetchText()
    if layouts.count > items.count + 8 {
      let kept = Set(items)
      layouts = layouts.filter { kept.contains($0.key) }
    }
    updateJumpButton()
    if let ready = firstPage, !order.isEmpty || meta?.status == .ready || meta?.status == .error {
      firstPage = nil
      DispatchQueue.main.async(execute: ready)
    }
  }

  // MARK: Where the reader is

  private var maxOffset: CGFloat {
    let inset = collectionView.adjustedContentInset
    return max(-inset.top, flow.collectionViewContentSize.height + inset.bottom - collectionView.bounds.height)
  }

  private var isAtBottom: Bool {
    // The bottom of what is readable: the visible rect less the composer over it.
    let inset = collectionView.adjustedContentInset
    // A pinned message rests a little under the top (`restore`), short of the end by as much:
    // only the room kept free under its turn is below, nothing to scroll to.
    let slack: CGFloat = pinned == nil ? 1 : 9
    return collectionView.contentOffset.y + collectionView.bounds.height - inset.bottom
      >= flow.collectionViewContentSize.height - slack
  }

  var viewport: CGFloat {
    let inset = collectionView.adjustedContentInset
    return collectionView.bounds.height - inset.top - inset.bottom
  }

  var pinnedIndex: Int? {
    pinned.flatMap { dataSource.indexPath(for: $0)?.item }
  }

  func row(at index: Int) -> (height: CGFloat, after: CGFloat) {
    guard let key = dataSource.itemIdentifier(for: IndexPath(item: index, section: 0)), let layout = layouts[key] else {
      return (0, 0)
    }
    return (layout.height, layout.after)
  }

  private func frame(of key: String) -> CGRect? {
    guard let indexPath = dataSource.indexPath(for: key) else { return nil }
    return flow.layoutAttributesForItem(at: indexPath)?.frame
  }

  private func captureAnchor(reflow: Bool = false) -> Anchor {
    let bottom = placed && atBottom
    let offset = collectionView.contentOffset.y
    if let pinned, let frame = frame(of: pinned) {
      return Anchor(key: pinned, offset: frame.minY - offset, bottom: bottom)
    }
    let top = offset + collectionView.adjustedContentInset.top
    if let row = flow.firstRow(at: top), items.indices.contains(row.indexPath.item) {
      // A long paragraph can span several screens after the window narrows.
      let progress = reflow && top > row.frame.minY && row.frame.height > 0
        ? (top - row.frame.minY) / row.frame.height : nil
      return Anchor(key: items[row.indexPath.item], offset: row.frame.minY - offset, bottom: bottom, progress: progress)
    }
    return Anchor(key: nil, offset: 0, bottom: bottom)
  }

  private func restore(_ anchor: Anchor) {
    guard !items.isEmpty else { return }
    if !placed || (lastSeen != nil && !store.showingSavedRows) {
      guard !store.order.isEmpty else { return }
      placed = true
      let boundary = store.showingSavedRows ? nil : lastSeen
      if !store.showingSavedRows { lastSeen = nil }
      if let lastSeen = boundary, let first = store.order.first(where: { (store.rows[$0]?.row.createdAt ?? 0) > lastSeen }),
        let row = frame(of: first)
      {
        let inset = collectionView.adjustedContentInset.top
        collectionView.contentOffset.y = min(maxOffset, max(-inset, row.minY - inset - 8))
        atBottom = isAtBottom
        setNewBelow(!atBottom)
      } else {
        collectionView.contentOffset.y = maxOffset
        atBottom = true
      }
      return
    }
    if pinScroll, let pinned, let frame = frame(of: pinned) {
      pinScroll = false
      let target = min(frame.minY - collectionView.adjustedContentInset.top - 8, maxOffset)
      scrollingToPin = !UIAccessibility.isReduceMotionEnabled && abs(target - collectionView.contentOffset.y) > 0.5
      collectionView.setContentOffset(CGPoint(x: 0, y: target), animated: scrollingToPin)
      return
    }
    // A finger on the list or a scroll to a pinned message wins over following.
    guard !collectionView.isTracking, !collectionView.isDecelerating, !scrollingToPin else { return }
    // A sent message has blank space below it until its reply fills the viewport.
    // From that point the end follows the stream. Dragging has already cleared the pin.
    if anchor.bottom, let pinned, let row = frame(of: pinned),
      maxOffset > row.minY - collectionView.adjustedContentInset.top {
      self.pinned = nil
    }
    if anchor.bottom && pinned == nil {
      collectionView.contentOffset.y = maxOffset
    } else if let key = anchor.key, let frame = frame(of: key) {
      let target = anchor.progress.map { frame.minY + frame.height * $0 - collectionView.adjustedContentInset.top }
        ?? (frame.minY - anchor.offset)
      if abs(target - collectionView.contentOffset.y) > 0.5 {
        collectionView.contentOffset.y = min(max(target, -collectionView.adjustedContentInset.top), maxOffset)
      }
    }
  }

  private func setNewBelow(_ new: Bool) {
    newDot.isHidden = !new
    jumpButton.accessibilityLabel = new ? "New messages below. Scroll to newest" : "Scroll to the newest message"
  }

  private func updateJumpButton() {
    if atBottom && !newDot.isHidden { setNewBelow(false) }
    let hidden = atBottom || store.order.isEmpty
    let visible = jumpButton.alpha > 0.5
    guard hidden == visible else { return }
    UIView.animate(withDuration: UIAccessibility.isReduceMotionEnabled ? 0 : 0.25, delay: 0, usingSpringWithDamping: 0.9, initialSpringVelocity: 0) {
      self.jumpButton.alpha = hidden ? 0 : 1
      self.jumpButton.transform = hidden ? CGAffineTransform(scaleX: 0.6, y: 0.6) : .identity
    }
  }

  /// Tells the replies on screen which part of them is in view.
  private func revealVisible() {
    let visible = collectionView.bounds
    for case let cell as TranscriptCell in collectionView.visibleCells {
      cell.reveal(visible, in: collectionView)
    }
  }

  /// Draws, in the background, the text a screen and a half above and below,
  /// so rows scrolling in show it at once instead of drawing it on the way.
  private func prefetchText() {
    let visible = collectionView.bounds
    guard visible.height > 0, !(abs(visible.minY - prefetchedAt) < visible.height / 4) else { return }
    prefetchedAt = visible.minY
    let region = visible.insetBy(dx: 0, dy: -visible.height * 1.5)
    let traits = traitCollection
    for attributes in flow.layoutAttributesForElements(in: region) ?? [] {
      guard let key = dataSource.itemIdentifier(for: attributes.indexPath), let layout = layouts[key],
        store.rows[key]?.row.streaming != true
      else { continue }
      let doc: DocLayout
      switch layout.content {
      case .assistant(let reply): doc = reply
      case .user(let user): doc = user.doc
      default: continue
      }
      let local = region.offsetBy(dx: -attributes.frame.minX, dy: -attributes.frame.minY)
      for piece in DocumentView.texts(in: doc, within: local) {
        TextRenderer.shared.prefetch(TextImageKey(text: piece.text, size: piece.size, traits: traits))
      }
    }
  }

  func scrollViewDidScroll(_ scrollView: UIScrollView) {
    revealVisible()
    prefetchText()
    let bottom = isAtBottom
    if bottom != atBottom {
      atBottom = bottom
      updateJumpButton()
    }
  }

  /// The keyboard or the composer changed how much of the list they cover:
  /// a reader at the bottom stays at the bottom.
  func scrollViewDidChangeAdjustedContentInset(_ scrollView: UIScrollView) {
    guard placed, atBottom, pinned == nil, !scrollView.isTracking else { return }
    scrollView.contentOffset.y = maxOffset
    view.setNeedsLayout()
  }

  func scrollViewDidEndScrollingAnimation(_ scrollView: UIScrollView) {
    scrollingToPin = false
  }

  func scrollViewWillBeginDragging(_ scrollView: UIScrollView) {
    scrollingToPin = false
    lastSeen = nil
    if pinned != nil {
      pinned = nil
      flow.invalidateLayout()
    }
  }

  func collectionView(_ collectionView: UICollectionView, willDisplay cell: UICollectionViewCell, forItemAt indexPath: IndexPath) {
    (cell as? TranscriptCell)?.reveal(collectionView.bounds, in: collectionView)
    guard dataSource.itemIdentifier(for: indexPath) == Special.older, !askedForOlder,
      store.meta?.loadingOlder != true
    else { return }
    askedForOlder = true
    model.send(["type": "thread.loadOlder", "threadId": store.id])
  }

  func collectionView(_ collectionView: UICollectionView, shouldSelectItemAt indexPath: IndexPath) -> Bool { false }

  func collectionView(_ collectionView: UICollectionView, shouldHighlightItemAt indexPath: IndexPath) -> Bool { false }

  var workThread: String { store.id }
  var liveWork: Bool { model.link?.phase == .open && !store.showingSavedRows && store.meta?.status == .ready }

  private var lastLive = false
  private var lastBusy = false

  func refreshWorkControls() {
    let live = liveWork
    let busy = store.meta?.running == true
    guard isViewLoaded, live != lastLive || busy != lastBusy else { return }
    let connectionChanged = live != lastLive
    lastLive = live
    lastBusy = busy
    // A cached row can be identical to its live replacement. Its buttons still
    // need to follow the connection, even if the body did not change.
    for case let cell as TranscriptCell in collectionView.visibleCells {
      guard let layout = layouts[cell.key],
        layout.check != nil || (connectionChanged && (cell is StepsCell || cell is FilesCell)) else { continue }
      cell.apply(layout, animated: false)
    }
  }

  private(set) var sentChecks = Set<String>()
  private var pendingChecks = Set<String>()

  func canActOnCheck(_ key: String, _ action: String) -> Bool {
    liveWork && !pendingChecks.contains(key) && !sentChecks.contains(key)
      && (action == "Stop" || action == "Show full report" || store.meta?.running != true)
  }

  func actOnCheck(_ key: String) {
    guard let check = store.rows[key]?.row.check, let action = check.action,
      canActOnCheck(key, action), let owner = model.link?.cacheOwner else { return }
    var request = ["threadId": store.id, "owner": owner]
    switch action {
    case "Stop":
      request["type"] = "automation.stopCheck"
      request["itemId"] = key
    case "Check again":
      request["type"] = "automation.check"
      request["choice"] = check.choice
      request["turnId"] = check.turnId
    case "Show full report":
      request["type"] = "thread.step"
      request["row"] = key
      request["part"] = "check"
    case "Send to the agent":
      request["type"] = "thread.sendCheck"
      request["row"] = key
    default: return
    }
    pendingChecks.insert(key)
    dirty.insert(key)
    schedule()
    Task {
      do {
        _ = try await model.request(request)
        if action == "Send to the agent" { sentChecks.insert(key) }
      } catch { showProblem(error.localizedDescription) }
      pendingChecks.remove(key)
      dirty.insert(key)
      schedule()
    }
  }

  func showHelper(_ id: String) {
    guard liveWork else { return }
    presentSheet(SubagentsScreen(threadId: store.id, subagentId: id))
  }

  func reviewWork(startingAt path: String?) {
    guard liveWork else { return }
    let bar = parent?.view.subviews.compactMap { $0 as? ChatBarView }.first
    presentSheet(ChangesSheet(threadId: store.id, startingAt: path, onComment: { [weak bar] in bar?.insert($0) }))
  }


  // MARK: Context

  func image(for key: String) -> UIImage? {
    model.images[key] ?? RemoteImages.shared.image(key)
  }

  func imageMissing(_ key: String) -> Bool {
    model.missingImages.contains(key) || RemoteImages.shared.failed(key)
  }

  func loadImage(_ image: ImageLayout) {
    let key = image.key
    guard !loadingImages.contains(key), self.image(for: key) == nil, !imageMissing(key) else { return }
    loadingImages.insert(key)
    if let picture = PhoneQueue.shared.items.lazy.flatMap(\.pictures).first(where: { $0.upload.uuidString == key }) {
      Task { [weak self] in
        let image = await Task.detached { UIImage(data: picture.bytes) }.value
        guard let self else { return }
        self.model.images[key] = image
        self.imageArrived(key)
      }
      return
    }
    if let url = URL(string: key), ["http", "https"].contains(url.scheme?.lowercased() ?? "") {
      RemoteImages.shared.load(url) { [weak self] in self?.imageArrived(key) }
    } else {
      Task { [weak self, model, store] in
        await model.loadImage(threadId: store.id, path: key)
        self?.imageArrived(key)
      }
    }
  }

  private func imageArrived(_ key: String) {
    loadingImages.remove(key)
    if waiting.contains(where: { $0.paths.contains(key) }) { metaDirty = true }
    for (row, layout) in layouts where layout.images.contains(key) {
      dirty.insert(row)
    }
    schedule()
  }

  private func imageSizes() -> ImageSizes {
    var sizes = ImageSizes()
    for (key, image) in model.images { sizes.loaded[key] = image.size }
    for (key, size) in RemoteImages.shared.sizes() { sizes.loaded[key] = size }
    sizes.missing = model.missingImages.union(RemoteImages.shared.failures())
    return sizes
  }

  func openImage(_ image: UIImage) {
    // Only the visible message can have opened the viewer. A set of image keys loses page order.
    func pictures(_ doc: DocLayout) -> [UIImage] {
      doc.blocks.compactMap {
        guard case .image(let picture) = $0.content else { return nil }
        return self.image(for: picture.key)
      }
    }
    for case let cell as TranscriptCell in collectionView.visibleCells {
      guard let layout = layouts[cell.key] else { continue }
      let pages: [UIImage]
      switch layout.content {
      case .user(let user): pages = user.attachments.compactMap { self.image(for: $0.path) }
      case .assistant(let doc): pages = pictures(doc)
      case .steps(let steps):
        pages = steps.pieces.compactMap { piece -> [UIImage]? in
          guard case .note(let doc) = piece.piece else { return nil }
          return pictures(doc)
        }.first { $0.contains { $0 === image } } ?? []
      default: continue
      }
      if pages.contains(where: { $0 === image }) {
        present(ImageViewer(image: image, images: pages, onReply: onImageReply), animated: true)
        return
      }
    }
    present(ImageViewer(image: image, onReply: onImageReply), animated: true)
  }

  func openLink(_ url: URL) {
    guard ["http", "https", "mailto"].contains(url.scheme?.lowercased() ?? "") else { return }
    UIApplication.shared.open(url)
  }

  func retryOpen() {
    model.send(["type": "thread.open", "threadId": store.id, "opening": store.delivery.id])
  }

  var turnAction: TurnAction? { store.meta?.turnAction }
  private var lastAction: TurnAction?
  private var lastRunning: Bool?
  private var bodies: [String: [String: StepBody]] = [:]
  private var reading: Set<String> = []

  func toggle(row key: String, part: String?) {
    guard let row = store.rows[key] else { return }
    if let part {
      if row.openRuns.remove(part) == nil || bodies[key]?[part] == nil {
        readStep(key, part, first: true)
        return
      }
      bodies[key]?[part] = nil
    } else {
      row.expanded.toggle()
      if !row.expanded && row.row.kind == .steps {
        row.openRuns.removeAll()
        bodies[key] = nil
      }
    }
    moveFold(key)
  }

  /// Read the body only on demand. A running command refreshes at most twice a second,
  /// including one final read when it ends. No refresh runs on the stream's delta path.
  private func readStep(_ key: String, _ part: String, first: Bool) {
    guard liveWork, let row = store.rows[key], first || row.openRuns.contains(part),
      reading.insert(part).inserted else { return }
    let running = row.row.runs?.contains { $0.steps.contains { "step:" + $0.id == part && $0.running } } == true
    let action = ["type": "thread.step", "threadId": store.id, "row": key, "part": part]
    Task { [weak self, weak row, model] in
      defer { self?.reading.remove(part) }
      do {
        let data = try await model.request(action)
        let body = try await Task.detached(priority: .userInitiated) {
          try JSONDecoder().decode(StepBody?.self, from: data)
        }.value
        guard let self, let body, let row, store.rows[key] === row, first || row.openRuns.contains(part) else { return }
        row.openRuns.insert(part)
        bodies[key, default: [:]][part] = body
        if first { moveFold(key) } else { dirty.insert(key); schedule() }
        if running {
          DispatchQueue.main.asyncAfter(deadline: .now() + 0.55) { [weak self] in self?.readStep(key, part, first: false) }
        }
      } catch {
        if first { self?.showProblem(error.localizedDescription) }
      }
    }
  }

  private func moveFold(_ key: String) {
    guard let row = store.rows[key] else { return }
    let ui = RowUI(bodies: bodies[key] ?? [:], expanded: row.expanded, openRuns: row.openRuns)
    let value = row.row
    let images = imageSizes()
    queue.async { [weak self, width, style, scale] in
      let layout = RowLayouts.make(value, ui: ui, width: width, style: style, images: images, scale: scale)
      DispatchQueue.main.async {
        guard let self, let current = self.store.rows[key], current.row == value,
          width == self.width, style === self.style, current.expanded == ui.expanded, current.openRuns == ui.openRuns else { return }
        let revealWork = value.kind == .steps && self.atBottom && !self.collectionView.isTracking
          && layout.height > (self.layouts[key]?.height ?? 0)
        self.layouts[key] = layout
        let cell = self.dataSource.indexPath(for: key).flatMap { self.collectionView.cellForItem(at: $0) as? TranscriptCell }
        UIView.animate(withDuration: UIAccessibility.isReduceMotionEnabled ? 0 : 0.28, delay: 0,
          options: [.allowUserInteraction, .beginFromCurrentState, .curveEaseInOut]) {
          self.collectionView.performBatchUpdates(nil)
          cell?.apply(layout, animated: true)
          // A low disclosure should not open entirely behind the composer. For long
          // logs, stop at the heading so the first steps and the way back stay visible.
          if revealWork, let frame = self.frame(of: key) {
            let top = frame.minY - self.collectionView.adjustedContentInset.top
            let target = min(top, self.maxOffset)
            if target > self.collectionView.contentOffset.y { self.collectionView.contentOffset.y = target }
          }
          if self.collectionView.contentOffset.y > self.maxOffset { self.collectionView.contentOffset.y = self.maxOffset }
          // A long message folded from its end would leave the reader far below it.
          if value.kind == .user, !ui.expanded, let path = self.dataSource.indexPath(for: key),
            let frame = self.flow.layoutAttributesForItem(at: path)?.frame {
            let top = self.collectionView.contentOffset.y + self.collectionView.adjustedContentInset.top
            if frame.minY < top { self.collectionView.contentOffset.y -= top - frame.minY + 8 }
          }
        }
        self.revealVisible()
      }
    }
  }

  // MARK: Replying

  func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
    guard gestureRecognizer === replyPan, touch.location(in: view).x > 32 else { return false }
    var hit = touch.view
    while let child = hit, child !== collectionView {
      if child is UIScrollView || child is UIControl { return false }
      // Keep the horizontal pan ahead of full-screen navigation while the chart
      // tracks a value. No message is dragged or quoted. The edge still goes back.
      if child is ChartView {
        replyKey = nil
        replyText = nil
        return true
      }
      if let cell = child as? TranscriptCell, let row = store.rows[cell.key]?.row,
        let text = messageText(row, at: touch.location(in: cell)), !text.isEmpty {
        replyText = text
        replyKey = cell.key
        return true
      }
      hit = child.superview
    }
    return false
  }

  func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
    let v = replyPan.velocity(in: view)
    return !menuShown && v.x > 1.5 * abs(v.y)
  }

  func gestureRecognizer(
    _ gestureRecognizer: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer
  ) -> Bool {
    other === navigationController?.interactiveContentPopGestureRecognizer
  }

  @objc private func replyDragged() {
    guard let key = replyKey, let path = dataSource.indexPath(for: key),
      let cell = collectionView.cellForItem(at: path) else { return }
    let distance = max(0, replyPan.translation(in: view).x)
    if replyPan.state == .changed || replyPan.state == .began {
      if !UIAccessibility.isReduceMotionEnabled {
        cell.contentView.transform = CGAffineTransform(translationX: min(distance * 0.5, 40), y: 0)
      }
      return
    }
    replyKey = nil
    UIView.animate(withDuration: UIAccessibility.isReduceMotionEnabled ? 0 : 0.2) { cell.contentView.transform = .identity }
    if replyPan.state == .ended, distance >= 64, let text = replyText {
      UISelectionFeedbackGenerator().selectionChanged()
      onQuote?(text)
    }
  }

  private func messageText(_ row: RowView, at point: CGPoint) -> String? {
    if row.kind == .assistant, var text = row.text, text.contains("```visual"),
      case .assistant(let doc) = layouts[row.key]?.content {
      for block in doc.blocks {
        if case .visual(let layout) = block.content,
          let range = text.range(of: "```visual\n" + layout.source + "\n```") {
          text.replaceSubrange(range, with: layout.copy.string)
        }
      }
      return text
    }
    if row.kind == .user || row.kind == .assistant { return row.text }
    guard case .steps(let layout) = layouts[row.key]?.content,
      let note = layout.pieces.first(where: { $0.id.hasPrefix("n:") && $0.frame.contains(point) }) else { return nil }
    return row.runs?.lazy.flatMap(\.steps).first { $0.id == note.id.dropFirst(2) }?.title
  }

  // MARK: Copying and selecting

  /// A context menu lifts the row's own cell out of the list and puts it back when
  /// it closes. A row redrawn or moved before then came back still dressed as the
  /// lifted preview, so changes wait.
  private var menuShown = false

  func collectionView(
    _ collectionView: UICollectionView, willDisplayContextMenu configuration: UIContextMenuConfiguration,
    animator: (any UIContextMenuInteractionAnimating)?
  ) {
    menuShown = true
  }

  func collectionView(
    _ collectionView: UICollectionView, willEndContextMenuInteraction configuration: UIContextMenuConfiguration,
    animator: (any UIContextMenuInteractionAnimating)?
  ) {
    let settle = { [weak self] in
      guard let self else { return }
      self.menuShown = false
      self.schedule()
    }
    if let animator { animator.addCompletion(settle) } else { settle() }
  }

  func collectionView(
    _ collectionView: UICollectionView, contextMenuConfigurationForItemsAt indexPaths: [IndexPath], point: CGPoint
  ) -> UIContextMenuConfiguration? {
    if let path = indexPaths.first, let id = dataSource.itemIdentifier(for: path), let menu = waitingMenu(id) {
      return UIContextMenuConfiguration(identifier: id as NSString, previewProvider: nil) { _ in menu }
    }
    guard let indexPath = indexPaths.first, let key = dataSource.itemIdentifier(for: indexPath),
      let row = store.rows[key]?.row, let cell = collectionView.cellForItem(at: indexPath),
      let text = messageText(row, at: cell.convert(point, from: collectionView)) ?? row.text, !text.isEmpty
    else { return nil }
    return UIContextMenuConfiguration(identifier: key as NSString, previewProvider: nil) { [weak self] _ in
      UIMenu(children: [
        UIAction(title: "Copy", image: Tabler.image("copy")) { _ in
          UIPasteboard.general.string = text
        },
        UIAction(title: "Copy as Markdown", image: Tabler.image("markdown")) { _ in
          UIPasteboard.general.setItems([["net.daringfireball.markdown": Data(text.utf8), "public.utf8-plain-text": text]])
        },
        UIAction(title: "Quote in Reply", image: Tabler.image("quote")) { _ in self?.onQuote?(text) },
        UIAction(title: "Share…", image: Tabler.image("share-2")) { _ in
          guard let self else { return }
          let share = UIActivityViewController(activityItems: [text], applicationActivities: nil)
          share.popoverPresentationController?.sourceView = self.collectionView
          share.popoverPresentationController?.sourceRect = CGRect(origin: point, size: CGSize(width: 1, height: 1))
          self.present(share, animated: true)
        },
        UIAction(title: "Select Text", image: Tabler.image("cursor-text")) { _ in
          self?.selectText(key, note: text)
        },
      ])
    }
  }

  private func selectText(_ key: String, note: String) {
    guard let layout = layouts[key] else { return }
    let text: NSAttributedString
    switch layout.content {
    case .steps: text = NSAttributedString(string: note, attributes: [.font: style.subheadline])
    case .assistant(let doc): text = DocumentView.selectable(doc)
    case .user(let user): text = user.text ?? NSAttributedString()
    case .notice(let value), .error(let value, _): text = value
    default: return
    }
    let controller = SelectTextController(text: text)
    present(UINavigationController(rootViewController: controller), animated: true)
  }
}

/// Changes to an open chat, as the transcript needs them.
struct ThreadChange {
  /// Rows that are new or changed.
  var rows: Set<String> = []
  var orderChanged = false
  var metaChanged = false
  /// Rows went away because a turn folded its work under "Worked for".
  var folding = false
  var reset = false
}

/// A message's text to select any part of, in a sheet.
final class SelectTextController: UIViewController {
  private let text: NSAttributedString

  init(text: NSAttributedString) {
    self.text = text
    super.init(nibName: nil, bundle: nil)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  override func viewDidLoad() {
    super.viewDidLoad()
    title = "Select Text"
    view.backgroundColor = .systemBackground
    let textView = UITextView(frame: view.bounds)
    textView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    textView.isEditable = false
    textView.isSelectable = true
    textView.attributedText = text
    textView.textContainerInset = UIEdgeInsets(top: 16, left: 16, bottom: 32, right: 16)
    textView.backgroundColor = .clear
    view.addSubview(textView)
    navigationItem.rightBarButtonItem = UIBarButtonItem(
      systemItem: .close, primaryAction: UIAction { [weak self] _ in self?.dismiss(animated: true) })
  }
}

/// A progressive blur at an edge of the list: under the title bar, strongest at
/// the top; under the composer, strongest at the bottom. Messages fade into the
/// bars rather than being cut off by them.
final class EdgeFadeView: UIView {
  private let edge: UIRectEdge
  private let blur = UIVisualEffectView(effect: UIBlurEffect(style: .systemUltraThinMaterial))
  private let blurMask = GradientView()
  private let tint = GradientView()

  init(edge: UIRectEdge) {
    self.edge = edge
    super.init(frame: .zero)
    isUserInteractionEnabled = false
    blurMask.gradient.colors = [UIColor.black.cgColor, UIColor.black.cgColor, UIColor.clear.cgColor]
    blurMask.gradient.locations = [0, 0.7, 1]
    if edge == .bottom {
      blurMask.gradient.startPoint = CGPoint(x: 0.5, y: 1)
      blurMask.gradient.endPoint = CGPoint(x: 0.5, y: 0)
      tint.gradient.startPoint = CGPoint(x: 0.5, y: 1)
      tint.gradient.endPoint = CGPoint(x: 0.5, y: 0)
    }
    blur.mask = blurMask
    addSubview(blur)
    addSubview(tint)
    registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (view: EdgeFadeView, _: UITraitCollection) in
      view.updateTint()
    }
    updateTint()
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  private func updateTint() {
    let background = UIColor.systemBackground.resolvedColor(with: traitCollection)
    tint.gradient.colors = [0.94, 0.86, 0].map { background.withAlphaComponent($0).cgColor }
    tint.gradient.locations = [0, 0.68, 1]
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    blur.frame = bounds
    blurMask.frame = blur.bounds
    tint.frame = bounds
  }
}

final class GradientView: UIView {
  override class var layerClass: AnyClass { CAGradientLayer.self }
  var gradient: CAGradientLayer { layer as! CAGradientLayer }
}

/// Pictures replies show from the web, kept while the app runs.
@MainActor
final class RemoteImages {
  static let shared = RemoteImages()
  private var images: [String: UIImage] = [:]
  private var failed: Set<String> = []
  private var waiting: [String: [() -> Void]] = [:]

  func image(_ key: String) -> UIImage? { images[key] }
  func failed(_ key: String) -> Bool { failed.contains(key) }
  func sizes() -> [String: CGSize] { images.mapValues(\.size) }
  func failures() -> Set<String> { failed }

  func load(_ url: URL, done: @escaping () -> Void) {
    let key = url.absoluteString
    if waiting[key] != nil {
      waiting[key]?.append(done)
      return
    }
    waiting[key] = [done]
    Task {
      let image: UIImage?
      do {
        let (data, _) = try await URLSession.shared.data(from: url)
        image = await Task.detached { UIImage(data: data)?.preparingForDisplay() }.value
      } catch {
        image = nil
      }
      if let image { images[key] = image } else { failed.insert(key) }
      let callbacks = waiting.removeValue(forKey: key) ?? []
      callbacks.forEach { $0() }
    }
  }
}

struct WaitingBubble: Equatable, Sendable {
  let id: String
  let text: String
  let paths: [String]
  let local: Bool
  let position: Int
  let count: Int
  var caption: String?
  var resume: String?
  var busy = false
  var canSteer = false

  @MainActor static func rows(_ store: ThreadStore) -> [Self] {
    let model = AppModel.shared
    let phone = PhoneQueue.shared
    let queue = store.meta?.queue ?? []
    let remote = queue.isEmpty ? nil : QueueOverview.queues[store.id]
    let name = model.link?.computerName ?? "computer"
    let held = queue.first?.held == true || remote?.held == true
    let steer = store.meta?.canSteer == true || held
    let ready = model.link?.phase == .open
    var rows = queue.enumerated().map { index, item in
      WaitingBubble(id: item.id, text: item.text, paths: item.paths ?? [], local: false,
        position: index, count: queue.count, busy: item.pending || !ready, canSteer: steer)
    }
    if let last = rows.indices.last {
      let scheduled = remote?.scheduled == true
      rows[last].caption = QueueOverview.caption(name: name, held: held, at: scheduled ? remote?.resetAt : nil)
      if held && ready && !scheduled { rows[last].resume = rows.first?.id }
    }
    let ids = Set(rows.map(\.id))
    let local = phone.items.filter { $0.group == store.id && !ids.contains($0.id) }
    for (index, item) in local.enumerated() {
      let busy = phone.active == item.id
      let line = item.problem.map { "Could not send. " + $0 + " Tap to retry." } ??
        (busy ? "Sending" : index == local.count - 1 ? (ready ? "On this phone · Waiting to send" : "On this phone · Goes when you’re connected") : nil)
      let paths = item.pictures.map { $0.path ?? $0.upload.uuidString }
      rows.append(Self(id: item.id, text: item.text, paths: paths, local: true, position: index,
        count: local.count, caption: line, busy: busy, canSteer: true))
    }
    return rows.filter { store.rows[$0.id] == nil }
  }
}

extension TranscriptController {
  @objc private func waitingChanged() {
    guard isViewLoaded else { return }
    let next = WaitingBubble.rows(store)
    if next == waiting { return }
    waiting = next
    metaDirty = true
    schedule()
  }

  func followQueue() {
    pinned = nil
    atBottom = true
    jumpToBottom()
  }

  func waitingMenu(_ id: String) -> UIMenu? {
    guard let item = waiting.first(where: { $0.id == id }), !item.busy else { return nil }
    var actions = [UIAction(title: "Edit", image: Tabler.image("pencil")) { [weak self] _ in self?.editWaiting(item) }]
    if item.canSteer {
      actions.append(UIAction(title: "Send Now", image: Tabler.image("circle-arrow-up")) { [weak self] _ in
        self?.sendWaiting(id)
      })
    }
    for (delta, title) in [(-1, "Move Up"), (1, "Move Down")] {
      let to = item.position + delta
      guard (0..<item.count).contains(to) else { continue }
      actions.append(UIAction(title: title) { [weak self] _ in
        self?.changeWaiting(item, .move(to), action: "thread.reorderQueued", index: to)
      })
    }
    actions.append(UIAction(title: "Remove", image: Tabler.image("trash"), attributes: .destructive) { [weak self] _ in
      self?.changeWaiting(item, .remove, action: "thread.unqueue")
    })
    return UIMenu(children: actions)
  }

  func sendWaiting(_ id: String) {
    guard let item = waiting.first(where: { $0.id == id }), !item.busy else { return }
    changeWaiting(item, .retry, action: "thread.steer")
  }

  private func changeWaiting(_ item: WaitingBubble, _ edit: PhoneQueue.Edit, action: String, index: Int = 0) {
    guard let owner = Drafts.shared.computer, !changing.contains(item.id) else { return }
    changing.insert(item.id)
    Task {
      defer { changing.remove(item.id) }
      do {
        if item.local {
          try await PhoneQueue.shared.edit(item.id, edit)
          if case .retry = edit, model.link?.phase != .open { model.send(["type": "reconnect"]) }
          if case .remove = edit, store.id.hasPrefix("local:"), PhoneQueue.shared.newChat(store.id) == nil {
            parent?.navigationController?.popViewController(animated: true)
          }
        } else {
          _ = try await model.request(["type": action, "threadId": store.id, "queuedId": item.id,
            "owner": owner, "index": index])
        }
      } catch { showProblem(error.localizedDescription) }
    }
  }

  private func editWaiting(_ item: WaitingBubble) {
    guard let owner = Drafts.shared.computer else { return }
    let alert = UIAlertController(title: "Edit Queued Message", message: nil, preferredStyle: .alert)
    alert.addTextField { $0.text = item.text }
    alert.addAction(UIAlertAction(title: "Cancel", style: .cancel))
    alert.addAction(UIAlertAction(title: "Save", style: .default) { [weak self, weak alert] _ in
      guard let self, let text = alert?.textFields?.first?.text, !text.isEmpty else { return }
      Task { [self] in
        do {
          if item.local { try await PhoneQueue.shared.edit(item.id, .replace(text)) }
          else {
            _ = try await self.model.request(["type": "outbox.edit", "owner": owner,
              "threadId": self.store.id, "id": item.id, "text": text])
          }
        } catch {
          guard Drafts.shared.computer == owner else { return }
          self.onDraft?(text)
          self.showProblem(error.localizedDescription + " Your edit is in the draft.")
        }
      }
    })
    present(alert, animated: true)
  }
}
