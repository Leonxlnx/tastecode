import UIKit

final class ImageViewer: UINavigationController {
  init(image: UIImage, images: [UIImage] = [], onReply: ((UIImage, String?) -> Void)? = nil) {
    let index = images.firstIndex { $0 === image }
    super.init(rootViewController: PicturePages(
      images: index == nil ? [image] : images, start: index ?? 0, onReply: onReply))
    // Keep the chat behind the viewer for the interactive drag down.
    modalPresentationStyle = .overFullScreen
    overrideUserInterfaceStyle = .dark
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }
}

private final class PicturePages: UIPageViewController, UIPageViewControllerDataSource,
  UIPageViewControllerDelegate, UIGestureRecognizerDelegate
{
  private let images: [UIImage]
  private let start: Int
  private let onReply: ((UIImage, String?) -> Void)?
  private var page: PicturePage? { viewControllers?.first as? PicturePage }
  private let shareItem = UIBarButtonItem()

  init(images: [UIImage], start: Int, onReply: ((UIImage, String?) -> Void)?) {
    self.images = images
    self.start = start
    self.onReply = onReply
    super.init(transitionStyle: .scroll, navigationOrientation: .horizontal, options: [.interPageSpacing: 12])
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .black
    if images.count > 1 { dataSource = self }
    delegate = self
    setViewControllers([PicturePage(images[start], start)], direction: .forward, animated: false)
    updateTitle()

    navigationItem.leftBarButtonItem = closeItem()
    shareItem.primaryAction = UIAction(image: Tabler.image("share-2", size: 22)) { [weak self] _ in
      guard let self, let image = self.page?.image else { return }
      let sheet = UIActivityViewController(activityItems: [image], applicationActivities: nil)
      sheet.popoverPresentationController?.barButtonItem = self.shareItem
      self.present(sheet, animated: true)
    }
    shareItem.accessibilityLabel = "Share"
    var tools = [shareItem]
    if let onReply {
      let markup = UIBarButtonItem(image: Tabler.image("pencil", size: 22), primaryAction: UIAction { [weak self] _ in
        guard let self, let image = self.page?.image else { return }
        self.present(MarkupController(image: image) { [weak self] result, notes in
          self?.dismiss(animated: true) { onReply(result, notes) }
        }, animated: true)
      })
      markup.accessibilityLabel = "Mark Up and Reply"
      markup.accessibilityHint = "Adds the edited picture and notes to your draft."
      tools.append(markup)
    }
    navigationItem.rightBarButtonItems = tools

    let drag = UIPanGestureRecognizer(target: self, action: #selector(pull(_:)))
    drag.maximumNumberOfTouches = 1
    drag.delegate = self
    view.addGestureRecognizer(drag)
    for case let scroll as UIScrollView in view.subviews {
      scroll.panGestureRecognizer.require(toFail: drag)
    }
  }

  private func updateTitle() {
    if images.count > 1, let page { title = "\(page.index + 1) of \(images.count)" }
  }

  func pageViewController(_ controller: UIPageViewController, didFinishAnimating finished: Bool,
    previousViewControllers: [UIViewController], transitionCompleted completed: Bool
  ) {
    if completed { updateTitle() }
  }

  func pageViewController(_ controller: UIPageViewController,
    viewControllerBefore current: UIViewController
  ) -> UIViewController? {
    guard let index = (current as? PicturePage)?.index, index > 0 else { return nil }
    return PicturePage(images[index - 1], index - 1)
  }

  func pageViewController(_ controller: UIPageViewController,
    viewControllerAfter current: UIViewController
  ) -> UIViewController? {
    guard let index = (current as? PicturePage)?.index, index + 1 < images.count else { return nil }
    return PicturePage(images[index + 1], index + 1)
  }

  func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
    guard let drag = gestureRecognizer as? UIPanGestureRecognizer, page?.atFit == true else { return false }
    let speed = drag.velocity(in: view)
    return speed.y > abs(speed.x)
  }

  @objc private func pull(_ drag: UIPanGestureRecognizer) {
    guard let surface = navigationController?.view else { return }
    let distance = max(0, drag.translation(in: surface.window).y)
    let height = max(1, surface.bounds.height)
    let reduce = UIAccessibility.isReduceMotionEnabled
    func move(_ y: CGFloat) {
      if !reduce { surface.transform = CGAffineTransform(translationX: 0, y: y) }
      surface.alpha = 1 - min(1, y / height)
    }
    switch drag.state {
    case .changed:
      move(distance)
    case .ended, .failed, .cancelled:
      let speed = drag.velocity(in: surface.window).y
      let close = drag.state == .ended && distance + speed * 0.16 > height * 0.22
      UIView.animate(withDuration: reduce ? 0.12 : 0.22, delay: 0, options: [.beginFromCurrentState, .curveEaseOut]) {
        move(close ? height : 0)
      } completion: { [weak self] finished in
        if finished && close { self?.dismiss(animated: false) }
      }
    default: break
    }
  }
}

private final class PicturePage: UIViewController, UIScrollViewDelegate {
  let index: Int
  let image: UIImage
  private let scroll = UIScrollView()
  private let picture = UIImageView()
  private var viewport = CGSize.zero
  var atFit: Bool { scroll.zoomScale <= 1 && !scroll.isZooming }

  init(_ image: UIImage, _ index: Int) {
    self.image = image
    self.index = index
    super.init(nibName: nil, bundle: nil)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  override func viewDidLoad() {
    super.viewDidLoad()
    scroll.delegate = self
    scroll.showsVerticalScrollIndicator = false
    scroll.showsHorizontalScrollIndicator = false
    scroll.contentInsetAdjustmentBehavior = .never
    view.addSubview(scroll)
    picture.image = image
    picture.isAccessibilityElement = true
    picture.accessibilityLabel = "Picture \(index + 1)"
    scroll.addSubview(picture)
    let tap = UITapGestureRecognizer(target: self, action: #selector(zoom(_:)))
    tap.numberOfTapsRequired = 2
    scroll.addGestureRecognizer(tap)
  }

  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    let frame = view.safeAreaLayoutGuide.layoutFrame
    guard !frame.isEmpty, frame.size != viewport || frame.origin != scroll.frame.origin else { return }
    viewport = frame.size
    scroll.frame = frame
    scroll.zoomScale = 1
    let fit = min(frame.width / image.size.width, frame.height / image.size.height)
    picture.frame = CGRect(x: 0, y: 0, width: image.size.width * fit, height: image.size.height * fit)
    scroll.contentSize = picture.bounds.size
    scroll.maximumZoomScale = max(5, frame.width / picture.bounds.width, frame.height / picture.bounds.height)
    scrollViewDidZoom(scroll)
    scroll.contentOffset = CGPoint(x: -scroll.contentInset.left, y: -scroll.contentInset.top)
  }

  func viewForZooming(in scrollView: UIScrollView) -> UIView? { picture }

  func scrollViewDidZoom(_ scrollView: UIScrollView) {
    let x = max(0, (scroll.bounds.width - picture.frame.width) / 2)
    let y = max(0, (scroll.bounds.height - picture.frame.height) / 2)
    scroll.contentInset = UIEdgeInsets(top: y, left: x, bottom: y, right: x)
    scroll.panGestureRecognizer.isEnabled = scroll.zoomScale > 1
  }

  @objc private func zoom(_ tap: UITapGestureRecognizer) {
    let animate = !UIAccessibility.isReduceMotionEnabled
    guard atFit else { scroll.setZoomScale(1, animated: animate); return }
    let point = tap.location(in: picture)
    let scale = min(scroll.maximumZoomScale, max(2.5, viewport.width / picture.bounds.width))
    let w = viewport.width / scale, h = viewport.height / scale
    scroll.zoom(to: CGRect(x: point.x - w / 2, y: point.y - h / 2, width: w, height: h), animated: animate)
  }
}
