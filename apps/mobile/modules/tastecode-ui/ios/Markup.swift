import PencilKit
import UIKit

private struct PicturePin: Equatable {
  var point: CGPoint
  var note: String
}

private final class PinButton: UIButton {
  override func titleRect(forContentRect contentRect: CGRect) -> CGRect {
    contentRect.insetBy(dx: 10, dy: 8)
  }
}

/// PencilKit registers strokes here. Pin edits go on the same stack.
private final class InkCanvas: PKCanvasView {
  let history = UndoManager()
  var paper = CGSize.zero

  override func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
    if gestureRecognizer === drawingGestureRecognizer {
      let point = gestureRecognizer.location(in: self)
      let rect = CGRect(origin: .zero, size: paper).applying(CGAffineTransform(scaleX: zoomScale, y: zoomScale))
      guard rect.contains(point) else { return false }
    }
    return super.gestureRecognizerShouldBegin(gestureRecognizer)
  }

  override var undoManager: UndoManager? { history }
}

final class MarkupController: UIViewController, PKCanvasViewDelegate {
  private let image: UIImage
  private let onDone: (UIImage, String?) -> Void
  private let stage = UIView()
  private let picture = UIImageView()
  private let canvas = InkCanvas()
  private let crop = CALayer()
  private let undo = UIButton(type: .system)
  private let redo = UIButton(type: .system)
  private let draw = UIButton(type: .system)
  private let drop = UIButton(type: .system)
  private let progress = UIActivityIndicatorView(style: .large)
  private let top = UIStackView()
  private let tools = UIStackView()
  private var swatches: [UIButton] = []
  private var pins: [PicturePin] = []
  private var markers: [UIButton] = []
  private var viewport = CGSize.zero
  private lazy var placement = UITapGestureRecognizer(target: self, action: #selector(place(_:)))
  private var ink = 0
  private var page = CGSize.zero
  private var history: UndoManager { canvas.history }
  override var undoManager: UndoManager? { history }

  // Vermilion, blue and reddish purple from the Okabe-Ito palette.
  private let inks: [(String, UIColor)] = [
    ("Vermilion", UIColor(red: 0.835, green: 0.369, blue: 0, alpha: 1)),
    ("Blue", UIColor(red: 0, green: 0.447, blue: 0.698, alpha: 1)),
    ("Purple", UIColor(red: 0.8, green: 0.475, blue: 0.655, alpha: 1)),
  ]

  init(image: UIImage, onDone: @escaping (UIImage, String?) -> Void) {
    self.image = image
    self.onDone = onDone
    super.init(nibName: nil, bundle: nil)
    modalPresentationStyle = .fullScreen
    overrideUserInterfaceStyle = .dark
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .black
    view.accessibilityViewIsModal = true
    stage.clipsToBounds = true
    view.addSubview(stage)
    picture.image = image
    stage.addSubview(picture)
    stage.addSubview(canvas)
    canvas.isOpaque = false
    canvas.backgroundColor = .clear
    // Keep PencilKit's ink the same on the screen and in the exported picture.
    canvas.overrideUserInterfaceStyle = .light
    canvas.contentInsetAdjustmentBehavior = .never
    canvas.showsVerticalScrollIndicator = false
    canvas.showsHorizontalScrollIndicator = false
    canvas.drawingPolicy = .anyInput
    canvas.panGestureRecognizer.minimumNumberOfTouches = 2
    crop.backgroundColor = UIColor.black.cgColor
    canvas.layer.mask = crop
    // Use fixed drawing coordinates so rotation only changes the zoom.
    let unit = 400 / min(image.size.width, image.size.height)
    page = CGSize(width: image.size.width * unit, height: image.size.height * unit)
    canvas.paper = page
    canvas.contentSize = page
    canvas.delegate = self
    canvas.addGestureRecognizer(placement)
    history.levelsOfUndo = 100
    for name in [Notification.Name.NSUndoManagerDidCloseUndoGroup, Notification.Name.NSUndoManagerDidUndoChange,
      Notification.Name.NSUndoManagerDidRedoChange] {
      NotificationCenter.default.addObserver(self, selector: #selector(updateHistory(_:)), name: name, object: history)
    }
    makeTools()
    view.addSubview(progress)
    progress.accessibilityLabel = "Saving picture"
  }

  private func makeTools() {
    func button(_ button: UIButton, _ icon: String, _ label: String, _ action: @escaping () -> Void) {
      button.configuration = .plain()
      button.setImage(Tabler.image(icon, size: 22, fixed: true), for: .normal)
      button.tintColor = .white
      button.accessibilityLabel = label
      button.addAction(UIAction { _ in action() }, for: .touchUpInside)
      button.widthAnchor.constraint(equalToConstant: 44).isActive = true
      button.heightAnchor.constraint(equalToConstant: 44).isActive = true
    }
    let cancel = UIButton(type: .system), done = UIButton(type: .system)
    button(cancel, "x", "Cancel") { [weak self] in self?.cancel() }
    button(undo, "restore", "Undo") { [weak self] in self?.history.undo() }
    button(redo, "restore", "Redo") { [weak self] in self?.history.redo() }
    redo.setImage(Tabler.image("restore", size: 22, fixed: true).withHorizontallyFlippedOrientation(), for: .normal)
    button(done, "check", "Done") { [weak self] in self?.finish() }
    done.configuration = .prominentGlass()
    done.setImage(Tabler.image("check", size: 22, fixed: true), for: .normal)
    done.tintColor = .systemBlue
    top.distribution = .equalSpacing
    for item in [cancel, undo, redo, done] { top.addArrangedSubview(item) }
    view.addSubview(top)
    button(draw, "pencil", "Draw") { [weak self] in self?.select(pin: false) }
    button(drop, "pin", "Add Pin") { [weak self] in self?.select(pin: true) }
    drop.accessibilityHint = "Tap the picture to add a numbered note."
    tools.addArrangedSubview(draw)
    tools.addArrangedSubview(drop)
    tools.setCustomSpacing(14, after: drop)
    for (index, color) in inks.enumerated() {
      let swatch = UIButton(type: .custom)
      button(swatch, "circle", color.0 + " ink") { [weak self] in
        self?.ink = index
        self?.select(pin: false)
      }
      swatch.setImage(nil, for: .normal)
      let dot = UIView(frame: CGRect(x: 10, y: 10, width: 24, height: 24))
      dot.isUserInteractionEnabled = false
      dot.backgroundColor = color.1
      dot.layer.cornerRadius = 12
      dot.layer.borderColor = UIColor.white.cgColor
      dot.layer.borderWidth = 1
      swatch.addSubview(dot)
      tools.addArrangedSubview(swatch)
      swatches.append(swatch)
    }
    let bar = GlassBar()
    bar.show(tools, animated: false)
    view.addSubview(bar)
    let safe = view.safeAreaLayoutGuide
    for item in [top, stage, bar] { item.translatesAutoresizingMaskIntoConstraints = false }
    NSLayoutConstraint.activate([
      top.topAnchor.constraint(equalTo: safe.topAnchor, constant: 4),
      top.leadingAnchor.constraint(equalTo: safe.leadingAnchor, constant: 16),
      top.trailingAnchor.constraint(equalTo: safe.trailingAnchor, constant: -16),
      stage.topAnchor.constraint(equalTo: top.bottomAnchor, constant: 6),
      stage.leadingAnchor.constraint(equalTo: safe.leadingAnchor),
      stage.trailingAnchor.constraint(equalTo: safe.trailingAnchor),
      stage.bottomAnchor.constraint(equalTo: bar.topAnchor, constant: -10),
      bar.centerXAnchor.constraint(equalTo: safe.centerXAnchor),
      bar.bottomAnchor.constraint(equalTo: safe.bottomAnchor, constant: -6),
    ])
    select(pin: false)
    view.accessibilityElements = [top, stage, bar]
    updateHistory()
  }

  private func select(pin: Bool) {
    placement.isEnabled = pin
    canvas.isDrawingEnabled = !pin
    canvas.panGestureRecognizer.minimumNumberOfTouches = 2
    canvas.tool = PKInkingTool(.monoline, color: inks[ink].1, width: 4)
    for (index, item) in ([draw, drop] + swatches).enumerated() {
      let active = index < 2 ? index == (pin ? 1 : 0) : index == ink + 2
      item.accessibilityTraits = active ? [.button, .selected] : .button
      item.layer.cornerRadius = 22
      item.backgroundColor = active ? UIColor.white.withAlphaComponent(0.2) : .clear
      item.layer.borderColor = UIColor.white.cgColor
      item.layer.borderWidth = active && index >= 2 ? 2 : 0
    }
  }

  @objc private func updateHistory(_ notification: Notification? = nil) {
    // The close notification arrives just before the group actually closes.
    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      self.undo.isEnabled = self.history.canUndo
      self.redo.isEnabled = self.history.canRedo
    }
  }

  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    progress.center = CGPoint(x: view.bounds.midX, y: view.bounds.midY)
    let size = stage.bounds.size
    guard size != viewport, size.width > 0, size.height > 0 else { return }
    viewport = size
    canvas.frame = stage.bounds
    let fit = min(max(1, size.width - 44) / page.width, max(1, size.height - 44) / page.height)
    canvas.maximumZoomScale = max(8, fit * 8)
    canvas.minimumZoomScale = fit
    canvas.zoomScale = fit
    centerPage()
    canvas.contentOffset = CGPoint(x: -canvas.contentInset.left, y: -canvas.contentInset.top)
    align()
  }

  func scrollViewDidZoom(_ scrollView: UIScrollView) {
    centerPage()
    align()
  }

  func scrollViewDidScroll(_ scrollView: UIScrollView) { align() }

  private func centerPage() {
    let x = max(22, (viewport.width - page.width * canvas.zoomScale) / 2)
    let y = max(22, (viewport.height - page.height * canvas.zoomScale) / 2)
    let inset = UIEdgeInsets(top: y, left: x, bottom: y, right: x)
    if canvas.contentInset != inset { canvas.contentInset = inset }
  }

  private func align() {
    let scale = canvas.zoomScale
    let size = CGSize(width: page.width * scale, height: page.height * scale)
    picture.frame = CGRect(x: -canvas.contentOffset.x, y: -canvas.contentOffset.y,
      width: size.width, height: size.height)
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    crop.frame = CGRect(origin: .zero, size: size)
    CATransaction.commit()
    for (pin, marker) in zip(pins, markers) {
      marker.center = screenPoint(pin.point)
    }
  }

  private func screenPoint(_ point: CGPoint) -> CGPoint {
    CGPoint(x: picture.frame.minX + point.x * canvas.zoomScale, y: picture.frame.minY + point.y * canvas.zoomScale)
  }

  @objc private func place(_ tap: UITapGestureRecognizer) {
    let point = tap.location(in: picture)
    guard picture.bounds.contains(point) else { return }
    edit(pins.count, at: CGPoint(x: point.x / canvas.zoomScale, y: point.y / canvas.zoomScale))
  }

  private func edit(_ index: Int, at point: CGPoint) {
    let existing = index < pins.count
    let alert = UIAlertController(title: "Pin \(index + 1)", message: nil, preferredStyle: .alert)
    alert.addTextField { field in
      field.placeholder = "What should change?"
      field.text = existing ? self.pins[index].note : nil
      field.returnKeyType = .done
      field.autocapitalizationType = .sentences
    }
    guard let field = alert.textFields?.first else { return }
    let save = UIAlertAction(title: "Save", style: .default) { [weak self] _ in
      guard let self, let text = field.text else { return }
      let note = text.components(separatedBy: .newlines).joined(separator: " ")
        .trimmingCharacters(in: .whitespacesAndNewlines)
      var next = self.pins
      let pin = PicturePin(point: point, note: note)
      if existing { next[index] = pin } else { next.append(pin) }
      self.replace(next)
    }
    save.isEnabled = existing
    field.addAction(UIAction { [weak field, weak save] _ in
      save?.isEnabled = field?.text?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false
    }, for: .editingChanged)
    alert.addAction(save)
    alert.preferredAction = save
    if existing {
      alert.addAction(UIAlertAction(title: "Delete Pin", style: .destructive) { [weak self] _ in
        guard let self else { return }
        var next = self.pins
        next.remove(at: index)
        self.replace(next)
      })
    }
    alert.addAction(UIAlertAction(title: "Cancel", style: .cancel))
    present(alert, animated: true)
  }

  private func replace(_ next: [PicturePin]) {
    guard pins != next else { return }
    history.registerUndo(withTarget: self) { [pins] editor in editor.replace(pins) }
    pins = next
    while markers.count > pins.count { markers.removeLast().removeFromSuperview() }
    for (index, pin) in pins.enumerated() {
      if index == markers.count {
        let marker = PinButton(type: .custom)
        marker.frame.size = CGSize(width: 44, height: 44)
        marker.tag = index
        marker.setTitle("\(index + 1)", for: .normal)
        marker.titleLabel?.font = .app(.headline, weight: .bold, traits: traitCollection)
        marker.titleLabel?.adjustsFontSizeToFitWidth = true
        marker.titleLabel?.adjustsFontForContentSizeCategory = true
        marker.setTitleColor(.black, for: .normal)
        // The visible disc leaves the bug in view. The whole 44 pt button takes touches.
        let disc = CALayer()
        disc.frame = marker.bounds.insetBy(dx: 6, dy: 6)
        disc.backgroundColor = UIColor.white.cgColor
        disc.cornerRadius = 16
        disc.borderWidth = 2
        disc.borderColor = UIColor.black.cgColor
        marker.layer.insertSublayer(disc, at: 0)
        marker.titleLabel?.minimumScaleFactor = 0.1
        marker.titleLabel?.textAlignment = .center
        marker.addTarget(self, action: #selector(tapped(_:)), for: .touchUpInside)
        let pan = UIPanGestureRecognizer(target: self, action: #selector(dragPin(_:)))
        pan.maximumNumberOfTouches = 1
        marker.addGestureRecognizer(pan)
        stage.addSubview(marker)
        markers.append(marker)
      }
      markers[index].accessibilityLabel = "Pin \(index + 1), \(pin.note)"
      markers[index].accessibilityHint = "Edit or delete this pin."
    }
    stage.accessibilityElements = markers
    align()
  }

  @objc private func tapped(_ marker: UIButton) { edit(marker.tag, at: pins[marker.tag].point) }

  @objc private func dragPin(_ pan: UIPanGestureRecognizer) {
    guard let marker = pan.view else { return }
    let point = pins[marker.tag].point
    let delta = pan.translation(in: stage)
    let next = CGPoint(x: min(page.width, max(0, point.x + delta.x / canvas.zoomScale)),
      y: min(page.height, max(0, point.y + delta.y / canvas.zoomScale)))
    switch pan.state {
    case .began, .changed: marker.center = screenPoint(next)
    case .ended:
      var changed = pins
      changed[marker.tag].point = next
      replace(changed)
    default: align()
    }
  }

  private func cancel() {
    guard !pins.isEmpty || !canvas.drawing.strokes.isEmpty else { dismiss(animated: true); return }
    let alert = UIAlertController(title: "Discard changes?", message: nil, preferredStyle: .alert)
    alert.addAction(UIAlertAction(title: "Keep Editing", style: .cancel))
    alert.addAction(UIAlertAction(title: "Discard", style: .destructive) { [weak self] _ in
      self?.dismiss(animated: true)
    })
    present(alert, animated: true)
  }

  private func finish() {
    let drawing = canvas.drawing
    guard !pins.isEmpty || !drawing.strokes.isEmpty else {
      dismiss(animated: true) { [image, onDone] in onDone(image, nil) }
      return
    }
    view.isUserInteractionEnabled = false
    progress.startAnimating()
    let export = MarkupExport(image: image, drawing: drawing, page: page, pins: pins)
    Task {
      let result = await Task.detached(priority: .userInitiated) { export.render() }.value
      progress.stopAnimating()
      view.isUserInteractionEnabled = true
      guard let result else {
        showProblem("This picture is too large to mark up. Try a smaller picture.")
        return
      }
      let notes = pins.enumerated().map { "\($0.offset + 1). \($0.element.note)" }.joined(separator: "\n")
      dismiss(animated: true) { [onDone] in onDone(result, notes.isEmpty ? nil : notes) }
    }
  }
}

/// Snapshot the value types before leaving the main thread. The view and
/// its current zoom never participate in the export.
private struct MarkupExport: @unchecked Sendable {
  let image: UIImage
  let drawing: PKDrawing
  let page: CGSize
  let pins: [PicturePin]

  func render() -> UIImage? {
    let size = CGSize(width: (image.size.width * image.scale).rounded(),
      height: (image.size.height * image.scale).rounded())
    // One standard-range output surface, at most 192 MiB. Keep PencilKit's
    // working images to small tiles even for a full-page screenshot.
    guard size.width * size.height <= 50_331_648, max(size.width, size.height) <= 65_535 else { return nil }
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1
    format.preferredRange = .standard
    let scale = size.width / page.width
    return UIGraphicsImageRenderer(size: size, format: format).image { context in
      image.draw(in: CGRect(origin: .zero, size: size))
      let bounds = drawing.bounds
      if !bounds.isEmpty {
        for y in stride(from: 0, to: Int(size.height), by: 1024) {
          for x in stride(from: 0, to: Int(size.width), by: 1024) {
            let tile = CGRect(x: CGFloat(x), y: CGFloat(y), width: min(1024, size.width - CGFloat(x)),
              height: min(1024, size.height - CGFloat(y)))
            // Render across each join so antialiasing sees both sides of the stroke.
            let padded = tile.insetBy(dx: -2, dy: -2)
            let source = padded.applying(CGAffineTransform(scaleX: 1 / scale, y: 1 / scale))
            guard source.intersects(bounds) else { continue }
            autoreleasepool {
              context.cgContext.saveGState()
              context.cgContext.clip(to: tile)
              // PencilKit lightens ink for dark mode; the picture keeps the colour that was drawn.
              UITraitCollection(userInterfaceStyle: .light).performAsCurrent {
                drawing.image(from: source, scale: scale).draw(in: padded)
              }
              context.cgContext.restoreGState()
            }
          }
        }
      }
      let cg = context.cgContext
      let radius = min(0.055 * min(size.width, size.height), 0.024 * max(size.width, size.height))
      for (index, pin) in pins.enumerated() {
        let center = CGPoint(x: min(size.width - radius, max(radius, pin.point.x * scale)),
          y: min(size.height - radius, max(radius, pin.point.y * scale)))
        let circle = CGRect(x: center.x - radius, y: center.y - radius, width: radius * 2, height: radius * 2)
        cg.setFillColor(UIColor.black.cgColor)
        cg.fillEllipse(in: circle)
        cg.setFillColor(UIColor.white.cgColor)
        cg.fillEllipse(in: circle.insetBy(dx: radius * 0.1, dy: radius * 0.1))
        let text = "\(index + 1)" as NSString
        let font = UIFont.boldSystemFont(ofSize: radius * min(1.05, 2.2 / CGFloat(text.length)))
        let attributes: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: UIColor.black]
        let label = text.size(withAttributes: attributes)
        text.draw(at: CGPoint(x: center.x - label.width / 2, y: center.y - label.height / 2),
          withAttributes: attributes)
      }
    }
  }
}
