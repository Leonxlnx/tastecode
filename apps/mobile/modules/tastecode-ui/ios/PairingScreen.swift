import AVFoundation
import PhotosUI
import CoreImage
import UIKit
import UniformTypeIdentifiers

final class PairingController: UIViewController {
  private enum Stage: Equatable {
    case welcome, reading, submitting, link, problem(String)
  }

  private let model = AppModel.shared
  private let rescan: Bool
  private let viewfinder = UIView()
  private let corners = CAShapeLayer()
  private let torch = UIButton(configuration: .glass())
  private let spinner = UIActivityIndicatorView(style: .large)
  private lazy var page = Onboarding(finder: viewfinder, spinner: spinner)
  private var scanner: ScannerUIView?
  private var stage: Stage = .welcome
  private var camera = CameraAccess.notDetermined
  private var applied: (Stage, CameraAccess, LinkView)?
  private var action: LinkIssue.Action?

  init(rescan: Bool = false) {
    self.rescan = rescan
    super.init(nibName: nil, bundle: nil)

  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .systemBackground
    view.addPinned(page)
    page.contentInsetAdjustmentBehavior = .always
    pasteConfiguration = UIPasteConfiguration(acceptableTypeIdentifiers: [UTType.text.identifier, UTType.url.identifier])
    page.primary.addAction(UIAction { [weak self] _ in self?.proceed() }, for: .touchUpInside)
    page.secondary.addAction(UIAction { [weak self] _ in self?.back() }, for: .touchUpInside)
    viewfinder.backgroundColor = .black
    viewfinder.layer.cornerRadius = 36
    viewfinder.layer.cornerCurve = .continuous
    viewfinder.clipsToBounds = true
    corners.strokeColor = UIColor.white.withAlphaComponent(0.9).cgColor
    corners.fillColor = nil
    corners.lineWidth = 4
    corners.lineCap = .round
    corners.lineJoin = .round
    torch.configuration?.image = Tabler.image("bolt", size: 22)
    torch.overrideUserInterfaceStyle = .dark
    torch.accessibilityLabel = "Flashlight"
    torch.addAction(UIAction { [weak self] _ in
      guard let self else { return }
      self.torch.isSelected.toggle()
      self.torch.accessibilityValue = self.torch.isSelected ? "On" : "Off"
      self.scanner?.setTorch(self.torch.isSelected)
    }, for: .touchUpInside)
    viewfinder.addSubview(torch)
    NotificationCenter.default.addObserver(
      self, selector: #selector(refreshCamera), name: UIApplication.didBecomeActiveNotification, object: nil)
    registerForTraitChanges([UITraitUserInterfaceStyle.self, UITraitPreferredContentSizeCategory.self, FontDesignTrait.self]) {
      (screen: PairingController, _: UITraitCollection) in
      screen.applied = nil
      screen.setNeedsUpdateProperties()
    }
    page.other.addAction(UIAction { [weak self] _ in
      guard let self else { return }
      let options = PairingOptions()
      options.target = self
      options.choosePhoto = { [weak self] in self?.choosePhoto() }
      self.presentSheet(UINavigationController(rootViewController: options), height: 410)
    }, for: .touchUpInside)
  }

  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    scanner?.frame = viewfinder.bounds
    torch.frame = CGRect(x: viewfinder.bounds.width - 56, y: 12, width: 44, height: 44)
    corners.frame = viewfinder.bounds
    corners.path = Self.corners(in: viewfinder.bounds.insetBy(dx: 58, dy: 58))
  }

  override func viewWillAppear(_ animated: Bool) {
    super.viewWillAppear(animated)
    applied = nil
    refreshCamera()
  }

  // The root swaps controllers as soon as the paired key is saved. Keep
  // this one confirmation above the chats while they load underneath.
  override func willMove(toParent parent: UIViewController?) {
    super.willMove(toParent: parent)
    guard parent == nil, let container = view.superview else { return }
    stopScanner()
    guard stage == .link || stage == .submitting, let link = model.link, link.paired,
      link.phase == .open || link.phase == .connecting else { return }
    let cover = UIView()
    cover.backgroundColor = .systemBackground
    cover.accessibilityViewIsModal = true
    container.addPinned(cover)
    let label = UILabel()
    label.font = .app(.title2, weight: .bold, traits: traitCollection)
    label.numberOfLines = 0
    label.textAlignment = .center
    label.text = "Connected to \(link.computerName ?? "your computer")"
    let mark = UIImageView(image: Tabler.image("check", size: 52))
    let stack = UIStackView(arrangedSubviews: [mark, label])
    stack.axis = .vertical
    stack.spacing = 16
    stack.alignment = .center
    stack.translatesAutoresizingMaskIntoConstraints = false
    cover.addSubview(stack)
    NSLayoutConstraint.activate([
      stack.centerYAnchor.constraint(equalTo: cover.centerYAnchor),
      stack.leadingAnchor.constraint(equalTo: cover.leadingAnchor, constant: 28),
      stack.trailingAnchor.constraint(equalTo: cover.trailingAnchor, constant: -28),
    ])
    UINotificationFeedbackGenerator().notificationOccurred(.success)
    UIAccessibility.post(notification: .announcement, argument: label.text)
    DispatchQueue.main.asyncAfter(deadline: .now() + 1.1) {
      UIView.animate(withDuration: UIAccessibility.isReduceMotionEnabled ? 0 : 0.2) {
        cover.alpha = 0
      } completion: { _ in cover.removeFromSuperview() }
    }
  }

  override func viewDidDisappear(_ animated: Bool) {
    super.viewDidDisappear(animated)
    stopScanner()
  }

  @objc private func refreshCamera() {
    if stage == .reading { camera = CameraAccess.current }
    setNeedsUpdateProperties()
  }

  override func updateProperties() {
    super.updateProperties()
    guard let link = model.link else { return }
    if link.pairing && applied?.2.pairing != true { stage = .link }
    if !link.paired && !link.pairing && stage == .link && applied?.2.pairing == true { stage = .welcome }
    if let applied, applied == (stage, camera, link) { return }
    let changed = applied?.0 != stage || applied?.2.issue != link.issue
    applied = (stage, camera, link)
    let looking = stage == .reading && camera == .authorized
    let busy = stage == .submitting || (stage == .link && link.issue == nil)
    let canPaste = !busy && stage != .link
    viewfinder.setHiddenIfChanged(!looking)
    if looking { startScanner() } else { stopScanner() }
    spinner.setAnimating(busy)
    spinner.setHiddenIfChanged(!busy)
    page.other.setHiddenIfChanged(!canPaste)
    page.permission.setHiddenIfChanged(stage != .link || link.issue != nil)
    page.secondary.setHiddenIfChanged((stage == .welcome && !rescan) || stage == .submitting)
    page.secondary.configuration?.title = stage == .link || rescan ? "Cancel" : "Back"
    var icon = camera == .notDetermined && stage == .reading ? "scan-eye" : "alert-circle"
    action = nil
    var button: String?
    switch stage {
    case .welcome:
      icon = "device-laptop"
      page.heading.text = "Pair a computer"
      page.detail.text = "In Syntax on your computer, open Settings › Phone › Pair a phone."
      button = "Scan Code"
    case .reading:
      switch camera {
      case .authorized, .notDetermined:
        page.heading.text = "Scan the pairing code"
        page.detail.text = "Point the camera at the code in Syntax under Settings › Phone › Pair a phone."
      case .unavailable:
        page.heading.text = "Camera unavailable"
        page.detail.text = "Tap Other Ways to paste a link or scan a saved picture."
      case .denied:
        page.heading.text = "Camera access is off"
        page.detail.text = "Allow camera access for Syntax to scan the code."
        action = .settings
      }
    case .problem(let message):
      page.heading.text = "Couldn’t pair"
      page.detail.text = message
      action = .scan
    case .submitting:
      page.heading.text = "Reading code…"
      page.detail.text = nil
    case .link:
      if let issue = link.issue {
        page.heading.text = issue.title
        page.detail.text = issue.message
        action = issue.action
      } else {
        page.heading.text = "Connecting to \(link.computerName ?? "your computer")…"
        page.detail.text = "Keep Syntax open on your computer."
      }
    }
    page.symbol.setHiddenIfChanged(looking || busy)
    page.symbol.image = Tabler.image(icon, size: 58)
    page.detail.setHiddenIfChanged(page.detail.text == nil)
    if let title = action?.title ?? button {
      page.primary.showAnswer(title, ready: true, traits: traitCollection)
      page.primary.isHidden = false
    } else { page.primary.isHidden = true }
    if changed {
      page.setContentOffset(CGPoint(x: 0, y: -page.adjustedContentInset.top), animated: false)
      UIAccessibility.post(notification: .screenChanged, argument: page.heading)
    }
  }

  private func proceed() {
    switch action {
    case .settings: LinkIssue.openSettings()
    case .retry: model.send(["type": "reconnect"])
    case .scan, nil: scan()
    }
  }

  private func back() {
    if rescan {
      dismiss(animated: true)
      return
    }
    if model.link?.pairing == true { model.send(["type": "pair.cancel"]) }
    stage = .welcome
    setNeedsUpdateProperties()
  }

  private func scan() {
    stage = .reading
    refreshCamera()
    guard camera == .notDetermined else { return }
    AVCaptureDevice.requestAccess(for: .video) { [weak self] _ in
      Task { @MainActor in self?.refreshCamera() }
    }
  }

  private func startScanner() {
    guard scanner == nil else { return }
    let scanner = ScannerUIView()
    self.scanner = scanner
    scanner.onCode = { [weak self] code in self?.pair(code) }
    scanner.onUnavailable = { [weak self] reason in
      self?.camera = reason == "denied" ? .denied : .unavailable
      self?.setNeedsUpdateProperties()
    }
    scanner.frame = viewfinder.bounds
    viewfinder.insertSubview(scanner, at: 0)
    viewfinder.layer.addSublayer(corners)
    scanner.start()
    torch.isHidden = !scanner.hasTorch
    torch.isSelected = false
    torch.accessibilityValue = "Off"
  }

  private func stopScanner() {
    scanner?.stop()
    scanner?.removeFromSuperview()
    scanner = nil
    corners.removeFromSuperlayer()
  }

  override func paste(itemProviders: [NSItemProvider]) {
    guard let provider = itemProviders.first else { return }
    let revision = UIPasteboard.general.changeCount
    let loaded: @Sendable (String?) -> Void = { [weak self] text in
      Task { @MainActor in
        guard let self else { return }
        let submit: () -> Void = { [weak self] in self?.pair(text ?? "", pasteRevision: revision) }
        if let options = self.presentedViewController as? UINavigationController,
          options.topViewController is PairingOptions {
          options.dismiss(animated: true, completion: submit)
        } else { submit() }
      }
    }
    if provider.canLoadObject(ofClass: String.self) {
      _ = provider.loadObject(ofClass: String.self) { text, _ in loaded(text) }
    } else {
      _ = provider.loadObject(ofClass: URL.self) { url, _ in loaded(url?.absoluteString) }
    }
  }

  private func pair(_ text: String, pasteRevision: Int? = nil, confirmed: Bool = false, name: String = "") {
    guard stage != .submitting, stage != .link, view.window != nil else { return }
    stage = .submitting
    stopScanner()
    setNeedsUpdateProperties()
    Task {
      do {
        _ = try await model.request(["type": "pair", "link": text, "confirmed": confirmed, "name": name])
        // Clear only the standalone code, never a message around it or a later copy.
        if let pasteRevision, UIPasteboard.general.changeCount == pasteRevision,
          UIPasteboard.general.numberOfItems == 1, text.hasPrefix("tastecode://pair?p="),
          text.dropFirst("tastecode://pair?p=".count).allSatisfy({ $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" }) {
          UIPasteboard.general.items = []
        }
        stage = .link
        if rescan { view.window?.rootViewController?.dismiss(animated: true) }
      } catch {
        if !confirmed, error.localizedDescription.contains("computer key has changed") {
          stage = .welcome
          let alert = UIAlertController(title: "Different computer key", message: "A saved computer has this name. Only add this key if the code is from your computer. The old pairing will stay separate.", preferredStyle: .alert)
          alert.addTextField { field in
            field.placeholder = "Computer name"
            field.autocapitalizationType = .words
            field.accessibilityLabel = "Computer name"
          }
          alert.addAction(UIAlertAction(title: "Cancel", style: .cancel))
          alert.addAction(UIAlertAction(title: "Add Computer", style: .default) { [weak self, weak alert] _ in
            self?.pair(text, pasteRevision: pasteRevision, confirmed: true, name: alert?.textFields?.first?.text ?? "")
          })
          present(alert, animated: true)
        } else { stage = .problem(error.localizedDescription) }
        UINotificationFeedbackGenerator().notificationOccurred(.error)
      }
      setNeedsUpdateProperties()
    }
  }

  /// Four corner marks: where the code goes.
  private static func corners(in rect: CGRect) -> CGPath {
    let arm = min(rect.width, rect.height) * 0.16
    let path = UIBezierPath()
    let marks: [(CGPoint, CGFloat, CGFloat)] = [
      (CGPoint(x: rect.minX, y: rect.minY), 1, 1),
      (CGPoint(x: rect.maxX, y: rect.minY), -1, 1),
      (CGPoint(x: rect.minX, y: rect.maxY), 1, -1),
      (CGPoint(x: rect.maxX, y: rect.maxY), -1, -1),
    ]
    for (point, dx, dy) in marks {
      path.move(to: CGPoint(x: point.x, y: point.y + dy * arm))
      path.addLine(to: point)
      path.addLine(to: CGPoint(x: point.x + dx * arm, y: point.y))
    }
    return path.cgPath
  }
}

private enum CameraAccess {
  case authorized, notDetermined, denied, unavailable

  static var current: CameraAccess {
    let access = AVCaptureDevice.authorizationStatus(for: .video)
    if access == .denied || access == .restricted { return .denied }
    guard AVCaptureDevice.default(for: .video) != nil else { return .unavailable }
    switch access {
    case .authorized: return .authorized
    case .notDetermined: return .notDetermined
    default: return .denied
    }
  }
}

extension PairingController: PHPickerViewControllerDelegate {
  private func choosePhoto() {
    var config = PHPickerConfiguration()
    config.filter = .images
    config.selectionLimit = 1
    let picker = PHPickerViewController(configuration: config)
    picker.delegate = self
    present(picker, animated: true)
  }

  func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
    picker.dismiss(animated: true)
    guard let provider = results.first?.itemProvider else { return }
    stage = .submitting
    setNeedsUpdateProperties()
    provider.loadDataRepresentation(forTypeIdentifier: UTType.image.identifier) { [weak self] data, _ in
      let code = data.flatMap { CIImage(data: $0) }.flatMap { image in
        CIDetector(ofType: CIDetectorTypeQRCode, context: nil,
          options: [CIDetectorAccuracy: CIDetectorAccuracyHigh])?.features(in: image)
          .compactMap { ($0 as? CIQRCodeFeature)?.messageString }
          .first { $0.hasPrefix("tastecode://pair?") }
      }
      Task { @MainActor in
        guard let self else { return }
        self.stage = .welcome
        if let code { self.pair(code) }
        else {
          self.stage = .problem("No Syntax code found. Choose a picture of the whole code.")
          self.setNeedsUpdateProperties()
        }
      }
    }
  }
}
