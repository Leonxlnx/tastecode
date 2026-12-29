import UIKit

/// A temporary chat gets its own composer and approvals. Closing it must never close its parent.
final class SideChat: UIViewController {
  private let id: String
  private let transcript: TranscriptController
  private var bar: ChatBarView!
  private var jump = 0
  private var closing = false
  private var opened = false

  init(threadId: String) {
    id = threadId
    let model = AppModel.shared
    transcript = TranscriptController(model: model, store: model.thread(threadId), jumpToken: 0)
    super.init(nibName: nil, bundle: nil)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  override func viewDidLoad() {
    super.viewDidLoad()
    title = "Side Chat"
    navigationItem.leftBarButtonItem = UIBarButtonItem(title: "Return", primaryAction: UIAction { [weak self] _ in
      self?.close()
    })
    view.backgroundColor = .systemBackground
    addChild(transcript)
    view.addPinned(transcript.view)
    transcript.didMove(toParent: self)
    bar = ChatBarView(store: AppModel.shared.thread(id)) { [weak self] in
      guard let self else { return }
      self.jump += 1
      self.transcript.jump(self.jump)
    }
    bar.host = self
    transcript.onQuote = { [weak self] text in self?.bar.quote(text) }
    bar.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(bar)
    let column = view.safeAreaLayoutGuide
    NSLayoutConstraint.activate([
      bar.leadingAnchor.constraint(equalTo: column.leadingAnchor),
      bar.trailingAnchor.constraint(equalTo: column.trailingAnchor),
      bar.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor),
    ])
    opened = true
    AppModel.shared.openThread(id)
  }

  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    transcript.bottomBar(max(0, view.bounds.height - view.safeAreaInsets.bottom - bar.frame.minY))
  }

  private func close() {
    guard !closing else { return }
    guard !PhoneQueue.shared.items.contains(where: { $0.threadId == id }) else {
      let alert = UIAlertController(title: "Message Waiting",
        message: "Let the message send or tap it to remove it before closing this side chat.", preferredStyle: .alert)
      alert.addAction(UIAlertAction(title: "OK", style: .cancel))
      present(alert, animated: true)
      return
    }
    guard AppModel.shared.link?.phase == .open else {
      let alert = UIAlertController(title: "Return to Main Chat?", message: "The computer is offline. The side chat may keep running until you reopen and close it.", preferredStyle: .alert)
      alert.addAction(UIAlertAction(title: "Stay", style: .cancel))
      alert.addAction(UIAlertAction(title: "Return", style: .default) { [weak self] _ in self?.dismiss(animated: true) })
      present(alert, animated: true)
      return
    }
    confirmChange("Close Side Chat?", "This stops the side chat and erases its temporary messages. Your main chat stays open.", "Close") { [weak self] in
      guard let self, AppModel.shared.link?.phase == .open else { return }
      self.closing = true
      self.view.isUserInteractionEnabled = false
      self.navigationItem.leftBarButtonItem?.isEnabled = false
      Task {
        do {
          _ = try await AppModel.shared.request(["type": "changes.closeSide", "threadId": self.id])
          self.dismiss(animated: true)
        } catch {
          self.closing = false
          self.view.isUserInteractionEnabled = true
          self.navigationItem.leftBarButtonItem?.isEnabled = true
          self.showProblem(error.localizedDescription)
        }
      }
    }
  }

  override func viewDidDisappear(_ animated: Bool) {
    super.viewDidDisappear(animated)
    if opened && (isBeingDismissed || navigationController?.isBeingDismissed == true) {
      opened = false
      AppModel.shared.closeThread(id)
    }
  }
}
