import UIKit

/// A transcript row. It places what its layout says at the frames it says,
/// with no constraints and no measuring of its own.
class TranscriptCell: UICollectionViewCell {
  weak var context: TranscriptContext?
  var key = ""

  override func prepareForReuse() {
    super.prepareForReuse()
    contentView.transform = .identity
  }

  func apply(_ layout: RowLayout, animated: Bool) {}

  /// Builds what is near the part of the list on screen; rows with long text override it.
  func reveal(_ visible: CGRect, in list: UIView) {}
}

final class AssistantCell: TranscriptCell {
  private let document = DocumentView()
  private var reportButton: UIButton?

  override init(frame: CGRect) {
    super.init(frame: frame)
    contentView.addSubview(document)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  override func prepareForReuse() {
    super.prepareForReuse()
    // Nothing is built until the list says which part of the reply is on screen.
    document.onScreen = .zero
  }

  override func apply(_ layout: RowLayout, animated: Bool) {
    guard case .assistant(let doc) = layout.content else { return }
    document.context = context
    document.rowKey = key
    let inset: CGFloat = layout.check == nil ? 0 : 12
    document.frame = CGRect(x: inset, y: inset, width: doc.width, height: doc.height)
    document.apply(doc)
    contentView.backgroundColor = layout.check == nil ? .clear : .secondarySystemBackground
    contentView.layer.cornerRadius = inset
    reportButton?.isHidden = true
    guard let action = layout.check?.action, let chat = context as? TranscriptController else { return }
    let button = reportButton ?? UIButton(type: .system)
    if reportButton == nil {
      reportButton = button
      contentView.addSubview(button)
      button.titleLabel?.numberOfLines = 0
      button.addAction(UIAction { [weak self] _ in
        guard let self else { return }
        (self.context as? TranscriptController)?.actOnCheck(self.key)
      }, for: .touchUpInside)
    }
    button.isHidden = false
    button.titleLabel?.font = chat.style.subheadline
    button.setTitle(chat.sentChecks.contains(key) ? "Sent to the agent" : action, for: .normal)
    button.isEnabled = chat.canActOnCheck(key, action)
    button.frame = CGRect(x: 12, y: doc.height + 18, width: doc.width, height: layout.height - doc.height - 24)
  }

  override func reveal(_ visible: CGRect, in list: UIView) {
    document.onScreen = document.convert(visible, from: list)
  }
}

/// What you sent: right-aligned on a quiet fill, with the pictures above it.
final class UserCell: TranscriptCell {
  private let bubble = UIView()
  private let text = DocumentView()
  private var thumbs: [AttachmentThumb] = []
  private let actions = UIButton(type: .custom)
  private let caption = UILabel()
  private let resume = UIButton(type: .system)
  private let more = UIButton(type: .system)
  private var firstWaiting: String?
  private var wasWaiting = false

  override init(frame: CGRect) {
    super.init(frame: frame)
    bubble.backgroundColor = .secondarySystemBackground
    bubble.layer.cornerRadius = 20
    bubble.layer.cornerCurve = .continuous
    bubble.addSubview(text)
    bubble.addSubview(more)
    more.addAction(UIAction { [weak self] _ in
      guard let self else { return }
      context?.toggle(row: key, part: nil)
    }, for: .touchUpInside)
    contentView.addSubview(bubble)
    actions.showsMenuAsPrimaryAction = true
    actions.isHidden = true
    caption.textColor = .secondaryLabel
    caption.numberOfLines = 0
    caption.textAlignment = .right
    resume.setTitle("Resume", for: .normal)
    resume.accessibilityLabel = "Resume queue"
    resume.addAction(UIAction { [weak self] _ in
      guard let self, let firstWaiting else { return }
      (context as? TranscriptController)?.sendWaiting(firstWaiting)
    }, for: .touchUpInside)
    [actions, caption, resume].forEach(contentView.addSubview)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  override func prepareForReuse() {
    super.prepareForReuse()
    text.onScreen = .zero
    wasWaiting = false
    bubble.alpha = 1
  }

  override func reveal(_ visible: CGRect, in list: UIView) {
    text.onScreen = text.convert(visible, from: list)
  }

  override func apply(_ layout: RowLayout, animated: Bool) {
    guard case .user(let user) = layout.content else { return }
    bubble.setHiddenIfChanged(user.text == nil)
    bubble.frame = user.bubble
    text.frame = CGRect(x: UserLayout.padding.left, y: UserLayout.padding.top, width: user.doc.width, height: user.doc.height)
    text.apply(user.doc)
    more.setHiddenIfChanged(user.more == nil)
    if let place = user.more {
      var look = UIButton.Configuration.plain()
      look.attributedTitle = AttributedString(user.expanded ? "Show less" : "Show more",
        attributes: .init([.font: UIFont.app(.subheadline, traits: traitCollection)]))
      look.image = Tabler.image(user.expanded ? "chevron-up" : "chevron-down", size: 14)
      look.imagePlacement = .trailing
      look.imagePadding = 4
      look.baseForegroundColor = .secondaryLabel
      look.contentInsets = .init(top: 0, leading: UserLayout.padding.left, bottom: 4, trailing: UserLayout.padding.right)
      more.contentHorizontalAlignment = .trailing
      UIView.performWithoutAnimation {
        more.configuration = look
        more.frame = place
        more.layoutIfNeeded()
      }
    }
    while thumbs.count < user.attachments.count {
      let thumb = AttachmentThumb()
      thumbs.append(thumb)
      contentView.addSubview(thumb)
    }
    while thumbs.count > user.attachments.count {
      thumbs.removeLast().removeFromSuperview()
    }
    for (thumb, attachment) in zip(thumbs, user.attachments) {
      thumb.frame = attachment.frame
      thumb.show(attachment.path, context: context)
      thumb.alpha = layout.waiting == nil ? 1 : 0.72
    }
    let pending = layout.waiting
    if wasWaiting && pending == nil && window != nil && !UIAccessibility.isReduceMotionEnabled {
      UIView.animate(withDuration: 0.2) { self.bubble.alpha = 1 }
    } else { bubble.alpha = pending == nil ? 1 : 0.72 }
    wasWaiting = pending != nil
    actions.isHidden = pending == nil
    firstWaiting = pending?.resume
    resume.isHidden = firstWaiting == nil
    caption.isHidden = pending?.caption == nil
    guard let pending else { actions.menu = nil; return }
    let width = user.bubble.maxX
    let y = user.bubble.maxY
    let extra = layout.height - y
    caption.font = .app(.footnote, traits: traitCollection)
    let stacked = firstWaiting != nil && caption.font.lineHeight > 22
    let stackedHeight: CGFloat = stacked ? max(44, ceil(caption.font.lineHeight) + 8) : 0
    let actionWidth: CGFloat = firstWaiting == nil || stacked ? 0 : 100
    caption.text = pending.caption
    caption.frame = CGRect(x: 0, y: y + 3, width: max(0, width - actionWidth), height: max(0, extra - stackedHeight - 3))
    resume.titleLabel?.font = .app(.footnote, weight: .semibold, traits: traitCollection)
    let buttonWidth = stacked ? min(width, ceil(resume.intrinsicContentSize.width) + 12) : 88
    resume.frame = CGRect(x: max(0, width - buttonWidth), y: stacked ? y + extra - stackedHeight : y,
      width: buttonWidth, height: stacked ? stackedHeight : extra)
    actions.frame = user.text == nil ? CGRect(x: 0, y: 0, width: width, height: y) : user.bubble
    actions.accessibilityLabel = pending.text.isEmpty ? "Queued picture" : pending.text
    actions.accessibilityHint = "Message actions"
    actions.isEnabled = !pending.busy
    actions.menu = (context as? TranscriptController)?.waitingMenu(pending.id)
    contentView.bringSubviewToFront(actions)
  }
}

/// One attached picture, read from the computer the first time it shows; a tap opens it whole.
final class AttachmentThumb: UIView {
  private let picture = UIImageView()
  private let spinner = UIActivityIndicatorView(style: .medium)
  private let icon = UIImageView(image: Tabler.image("photo", size: 24))
  private weak var context: TranscriptContext?

  override init(frame: CGRect) {
    super.init(frame: frame)
    backgroundColor = .secondarySystemBackground
    layer.cornerRadius = 16
    layer.cornerCurve = .continuous
    clipsToBounds = true
    picture.contentMode = .scaleAspectFill
    icon.tintColor = .tertiaryLabel
    icon.contentMode = .center
    [picture, spinner, icon].forEach(addSubview)
    isAccessibilityElement = true
    accessibilityLabel = "Attached picture"
    accessibilityTraits = [.image, .button]
    addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(open)))
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  func show(_ path: String, context: TranscriptContext?) {
    self.context = context
    let image = context?.image(for: path)
    picture.image = image
    picture.setHiddenIfChanged(image == nil)
    let missing = image == nil && context?.imageMissing(path) == true
    icon.setHiddenIfChanged(!missing)
    if image == nil && !missing {
      spinner.setAnimating(true)
      context?.loadImage(ImageLayout(key: path, source: path, alt: "", state: .loading, frame: .zero, label: nil))
    } else {
      spinner.setAnimating(false)
    }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    picture.frame = bounds
    icon.frame = bounds
    spinner.center = CGPoint(x: bounds.midX, y: bounds.midY)
  }

  @objc private func open() {
    guard let image = picture.image else { return }
    context?.openImage(image)
  }
}

final class NoticeCell: TranscriptCell {
  private let text = TextBlockView()

  override init(frame: CGRect) {
    super.init(frame: frame)
    contentView.addSubview(text)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  override func apply(_ layout: RowLayout, animated: Bool) {
    guard case .notice(let value) = layout.content else { return }
    text.text = value
    text.frame = CGRect(x: 0, y: 0, width: bounds.width, height: layout.height)
  }
}

final class ErrorCell: TranscriptCell {
  private let icon = UIImageView(image: Tabler.image("alert-triangle-filled", size: 18))
  private let text = TextBlockView()

  override init(frame: CGRect) {
    super.init(frame: frame)
    icon.tintColor = .systemRed
    icon.contentMode = .center
    contentView.addSubview(icon)
    contentView.addSubview(text)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  override func apply(_ layout: RowLayout, animated: Bool) {
    guard case .error(let value, let frame) = layout.content else { return }
    text.text = value
    text.frame = frame
    let line = (value.attribute(.font, at: 0, effectiveRange: nil) as? UIFont)?.lineHeight ?? 18
    icon.frame = CGRect(x: 0, y: 0, width: 18, height: ceil(line))
  }
}

/// The agent's plan for the turn under way, ticked off as it goes.
final class PlanCell: TranscriptCell {
  private let title = TextBlockView()
  private var rows: [(icon: UIImageView, text: TextBlockView)] = []

  override init(frame: CGRect) {
    super.init(frame: frame)
    contentView.addSubview(title)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  override func apply(_ layout: RowLayout, animated: Bool) {
    guard case .plan(let plan) = layout.content else { return }
    title.text = plan.title
    title.frame = CGRect(x: 0, y: 0, width: bounds.width, height: plan.lineHeight)
    while rows.count < plan.items.count {
      let icon = UIImageView()
      icon.contentMode = .center
      let text = TextBlockView()
      contentView.addSubview(icon)
      contentView.addSubview(text)
      rows.append((icon, text))
    }
    while rows.count > plan.items.count {
      let row = rows.removeLast()
      row.icon.removeFromSuperview()
      row.text.removeFromSuperview()
    }
    for (row, item) in zip(rows, plan.items) {
      let symbol = item.status == "done" ? "circle-check-filled" : item.status == "running" ? "circle-dotted" : "circle"
      row.icon.image = Tabler.image(symbol, size: 16)
      row.icon.tintColor = item.status == "pending" ? .tertiaryLabel : .label
      row.icon.frame = CGRect(x: 0, y: item.frame.minY, width: 18, height: plan.lineHeight)
      if item.status == "running" {
        if row.icon.layer.animation(forKey: "spin") == nil {
          let spin = CABasicAnimation(keyPath: "transform.rotation.z")
          spin.toValue = CGFloat.pi * 2
          spin.duration = 2.4
          spin.repeatCount = .infinity
          row.icon.layer.add(spin, forKey: "spin")
        }
      } else {
        row.icon.layer.removeAnimation(forKey: "spin")
      }
      row.text.text = item.text
      row.text.frame = item.frame
    }
  }
}

final class OlderCell: TranscriptCell {
  private let spinner = UIActivityIndicatorView(style: .medium)

  override init(frame: CGRect) {
    super.init(frame: frame)
    contentView.addSubview(spinner)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  override func apply(_ layout: RowLayout, animated: Bool) {
    guard case .older(let loading) = layout.content else { return }
    spinner.setAnimating(true)
    spinner.alpha = loading ? 1 : 0.4
    spinner.center = CGPoint(x: bounds.width / 2, y: layout.height / 2)
  }
}

final class PlaceholderCell: TranscriptCell {
  private let spinner = UIActivityIndicatorView(style: .medium)
  private let message = TextBlockView()
  private let retry = UIButton(configuration: .glass())

  override init(frame: CGRect) {
    super.init(frame: frame)
    var configuration = UIButton.Configuration.glass()
    configuration.title = "Try Again"
    retry.configuration = configuration
    retry.addTarget(self, action: #selector(tryAgain), for: .touchUpInside)
    [spinner, message, retry].forEach(contentView.addSubview)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  override func apply(_ layout: RowLayout, animated: Bool) {
    guard case .placeholder(let placeholder) = layout.content else { return }
    let width = bounds.width
    if placeholder.loading {
      spinner.setAnimating(true)
      spinner.center = CGPoint(x: width / 2, y: 130)
      message.setHiddenIfChanged(true)
      retry.setHiddenIfChanged(true)
    } else {
      spinner.setAnimating(false)
      message.setHiddenIfChanged(false)
      retry.setHiddenIfChanged(false)
      message.text = placeholder.message
      message.frame = placeholder.messageFrame
      let size = retry.sizeThatFits(CGSize(width: width, height: 44))
      retry.frame = CGRect(x: (width - size.width) / 2, y: placeholder.buttonY, width: size.width, height: max(size.height, 36))
    }
  }

  @objc private func tryAgain() {
    context?.retryOpen()
  }
}
