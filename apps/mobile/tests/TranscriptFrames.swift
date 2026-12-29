import UIKit

/// Run from a Release simulator test host. The scroll crosses an expanded turn of
/// 400 steps while the last answer of the chat grows by one point per update.
@MainActor final class TranscriptFrames: NSObject, TranscriptLayoutSource, UICollectionViewDataSource {
  var count = 0
  var reads = 0
  var tail: CGFloat = 40
  var pinnedIndex: Int? { nil }
  var viewport: CGFloat { 800 }
  let work: RowLayout

  override init() {
    let steps = (0..<400).map { StepView(id: String($0), icon: .run, mono: true, title: "Run",
      detail: "echo \($0)", running: false, failed: false) }
    let row = RowView(key: "first", kind: .steps, settled: true, summary: "Ran 400 commands", steps: steps)
    work = RowLayouts.make(row, ui: RowUI(expanded: true), width: 362,
      style: TranscriptStyle(traits: .current), images: ImageSizes(), scale: 3)
    super.init()
  }

  func row(at index: Int) -> (height: CGFloat, after: CGFloat) {
    reads += 1
    return (index == count - 1 ? tail : index == 0 ? work.height : 40, 0)
  }

  func collectionView(_ list: UICollectionView, numberOfItemsInSection section: Int) -> Int { count }

  func collectionView(_ list: UICollectionView, cellForItemAt path: IndexPath) -> UICollectionViewCell {
    let cell = list.dequeueReusableCell(withReuseIdentifier: path.item == 0 ? "steps" : "row", for: path)
    (cell as? StepsCell)?.apply(work, animated: false)
    return cell
  }

  static func run() {
    // At phone widths the timer and row stay in place from the first thought to the answer.
    let style = TranscriptStyle(traits: UITraitCollection(preferredContentSizeCategory: .large))
    var turn = RowView(key: "work:t", kind: .steps, stepStartedAt: 1000, live: true,
      summary: "Thinking", steps: [])
    func layout(open: Bool = false) -> StepsLayout {
      let row = RowLayouts.make(turn, ui: RowUI(expanded: open), width: 400,
        style: style, images: ImageSizes(), scale: 3)
      guard case .steps(let result) = row.content else { preconditionFailure() }
      return result
    }
    let first = layout()
    turn.summary = "Running the verification suite"
    turn.steps = [StepView(id: "c", icon: .run, title: "Run", detail: "npm test", running: true, failed: false)]
    let running = layout()
    precondition(first.height >= 44 && first.height == running.height)
    precondition(first.heading.clockWidth == running.heading.clockWidth && running.pieces.isEmpty)
    let open = layout(open: true)
    precondition(open.heading.title == "Work so far" && open.pieces.count == 1)
    precondition(open.pieces[0].frame.height >= 44)
    turn.live = false
    turn.settled = true
    turn.summary = "Worked for 46s · Ran 1 command"
    precondition(layout().height == first.height && layout().heading.since == nil)

    for count in [400, 10_000] {
      let probe = TranscriptFrames()
      probe.count = count
      let layout = TranscriptLayout()
      layout.source = probe
      let list = UICollectionView(frame: CGRect(x: 0, y: 0, width: 402, height: 800), collectionViewLayout: layout)
      list.register(UICollectionViewCell.self, forCellWithReuseIdentifier: "row")
      list.register(StepsCell.self, forCellWithReuseIdentifier: "steps")
      list.dataSource = probe
      list.reloadData()
      list.layoutIfNeeded()
      for mode in ["grow", "scroll"] {
        probe.reads = 0
        let start = CACurrentMediaTime()
        for i in 0..<80 {
          probe.tail += 1
          let change = UICollectionViewLayoutInvalidationContext()
          let last = IndexPath(item: count - 1, section: 0)
          change.invalidateItems(at: [last])
          layout.invalidateLayout(with: change)
          if mode == "scroll" { list.contentOffset.y = CGFloat(i * 120) }
          list.layoutIfNeeded()
          for case let cell as StepsCell in list.visibleCells { cell.reveal(list.bounds, in: list) }
          precondition(layout.layoutAttributesForItem(at: last)?.frame.height == probe.tail)
        }
        NSLog("FrameProbe %d %@ %.4f ms %d reads", count, mode, (CACurrentMediaTime()-start)*1000/80, probe.reads/80)
        precondition(probe.reads == 80)
      }
    }
  }
}
