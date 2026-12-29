import UIKit

/// A single, scrollable page for both setup and the scanner. Keep Paste
/// reachable even with the largest text size and in a narrow split view.
final class Onboarding: UIScrollView {
  let stack = UIStackView()
  let symbol = UIImageView()
  let heading = UILabel()
  let detail = UILabel()
  let permission = UILabel()
  let primary = UIButton(configuration: .prominentGlass())
  let secondary = UIButton(configuration: .plain())
  let other = UIButton(configuration: .plain())

  init(finder: UIView, spinner: UIView) {
    super.init(frame: .zero)
    let page = UIView()
    page.translatesAutoresizingMaskIntoConstraints = false
    addSubview(page)
    stack.translatesAutoresizingMaskIntoConstraints = false
    stack.axis = .vertical
    stack.alignment = .center
    stack.spacing = 16
    page.addSubview(stack)
    symbol.tintColor = .label
    symbol.contentMode = .center
    heading.accessibilityTraits = .header
    for label in [heading, detail, permission] {
      label.textAlignment = .center
      label.numberOfLines = 0
      label.textColor = label === heading ? .label : .secondaryLabel
      label.setContentCompressionResistancePriority(UILayoutPriority(999), for: .vertical)
    }
    permission.text = "Allow Local Network access so Syntax can reach your computer."
    other.configuration?.title = "Other Ways"
    other.configuration?.baseForegroundColor = .secondaryLabel
    for part in [symbol, finder, spinner, heading, detail, permission, primary, other, secondary] {
      stack.addArrangedSubview(part)
    }
    stack.setCustomSpacing(28, after: detail)
    stack.setCustomSpacing(6, after: primary)
    let width = stack.widthAnchor.constraint(equalTo: page.widthAnchor, constant: -48)
    let height = page.heightAnchor.constraint(equalTo: frameLayoutGuide.heightAnchor)
    let square = finder.heightAnchor.constraint(equalTo: finder.widthAnchor)
    let wide = finder.widthAnchor.constraint(equalTo: stack.widthAnchor)
    width.priority = .defaultHigh
    wide.priority = .defaultHigh
    height.priority = .defaultLow
    square.priority = UILayoutPriority(999)
    NSLayoutConstraint.activate([
      page.topAnchor.constraint(equalTo: contentLayoutGuide.topAnchor),
      page.bottomAnchor.constraint(equalTo: contentLayoutGuide.bottomAnchor),
      page.leadingAnchor.constraint(equalTo: contentLayoutGuide.leadingAnchor),
      page.trailingAnchor.constraint(equalTo: contentLayoutGuide.trailingAnchor),
      page.widthAnchor.constraint(equalTo: frameLayoutGuide.widthAnchor),
      page.heightAnchor.constraint(greaterThanOrEqualTo: frameLayoutGuide.heightAnchor), height,
      stack.widthAnchor.constraint(lessThanOrEqualToConstant: 400), width,
      stack.widthAnchor.constraint(lessThanOrEqualTo: page.widthAnchor, constant: -48),
      stack.centerXAnchor.constraint(equalTo: page.centerXAnchor),
      stack.centerYAnchor.constraint(equalTo: page.centerYAnchor),
      stack.topAnchor.constraint(greaterThanOrEqualTo: page.topAnchor, constant: 24),
      finder.widthAnchor.constraint(lessThanOrEqualToConstant: 340), wide, square,
    ])
    for button in [primary, secondary, other] as [UIView] {
      let target = button.heightAnchor.constraint(greaterThanOrEqualToConstant: 44)
      target.priority = UILayoutPriority(999)
      target.isActive = true
    }
    for button in [primary, secondary, other] {
      button.titleLabel?.numberOfLines = 0
      button.configuration?.titleLineBreakMode = .byWordWrapping
    }
    secondary.configuration?.baseForegroundColor = .label
    updateFonts()
    registerForTraitChanges([UITraitPreferredContentSizeCategory.self, UITraitLegibilityWeight.self, FontDesignTrait.self]) {
      (page: Onboarding, _: UITraitCollection) in page.updateFonts()
    }
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  private func updateFonts() {
    heading.font = .app(.title1, weight: .bold, traits: traitCollection)
    detail.font = .app(.body, traits: traitCollection)
    permission.font = .app(.subheadline, traits: traitCollection)
  }
}

final class PairingOptions: UIViewController {
  weak var target: PairingController?
  var choosePhoto: () -> Void = {}

  override func viewDidLoad() {
    super.viewDidLoad()
    title = "Other Ways"
    view.backgroundColor = .systemBackground
    navigationItem.rightBarButtonItem = UIBarButtonItem(systemItem: .done, primaryAction: UIAction { [weak self] _ in
      self?.dismiss(animated: true)
    })
    let scroll = UIScrollView()
    view.addPinned(scroll)
    let stack = UIStackView()
    stack.axis = .vertical
    stack.alignment = .center
    stack.spacing = 12
    stack.translatesAutoresizingMaskIntoConstraints = false
    scroll.addSubview(stack)
    let configuration = UIPasteControl.Configuration()
    configuration.displayMode = .iconAndLabel
    configuration.cornerStyle = .capsule
    let paste = UIPasteControl(configuration: configuration)
    paste.target = target
    let photo = UIButton(configuration: .glass())
    photo.configuration?.title = "Scan Saved Picture"
    photo.titleLabel?.numberOfLines = 0
    photo.addAction(UIAction { [weak self] _ in
      guard let self else { return }
      self.dismiss(animated: true, completion: self.choosePhoto)
    }, for: .touchUpInside)
    func note(_ text: String) -> UILabel {
      let label = UILabel()
      label.text = text
      label.textAlignment = .center
      label.font = .app(.subheadline, traits: traitCollection)
      label.adjustsFontForContentSizeCategory = true
      label.textColor = .secondaryLabel
      label.numberOfLines = 0
      return label
    }
    let instructions = note("Choose Copy link on your Mac. Paste it here with Universal Clipboard, or send it to yourself and open the link on this device.")
    for part in [paste, instructions, photo, note("Choose a picture of the whole code.")] as [UIView] {
      stack.addArrangedSubview(part)
    }
    stack.setCustomSpacing(28, after: instructions)
    NSLayoutConstraint.activate([
      stack.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor, constant: 18),
      stack.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor, constant: -24),
      stack.leadingAnchor.constraint(equalTo: scroll.contentLayoutGuide.leadingAnchor, constant: 24),
      stack.trailingAnchor.constraint(equalTo: scroll.contentLayoutGuide.trailingAnchor, constant: -24),
      stack.widthAnchor.constraint(equalTo: scroll.frameLayoutGuide.widthAnchor, constant: -48),
      paste.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
      photo.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
    ])
  }
}
