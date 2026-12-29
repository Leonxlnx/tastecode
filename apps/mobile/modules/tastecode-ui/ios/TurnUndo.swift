import UIKit

@MainActor enum ChangeUI {
  static func live(_ id: String) -> Bool {
    let model = AppModel.shared
    guard model.link?.phase == .open else { return false }
    let store = model.thread(id)
    return !store.showingSavedRows && store.meta?.status == .ready
  }

  static var listLive: Bool {
    let model = AppModel.shared
    return model.link?.phase == .open && model.chats.status == .ready && model.chats.error == nil
  }
}

extension UIViewController {
  func confirmChange(_ title: String, _ detail: String, _ verb: String, destructive: Bool = true, run: @escaping () -> Void) {
    let alert = UIAlertController(title: title, message: detail, preferredStyle: .alert)
    alert.addAction(UIAlertAction(title: "Cancel", style: .cancel))
    alert.addAction(UIAlertAction(title: verb, style: destructive ? .destructive : .default) { _ in run() })
    present(alert, animated: true)
  }
}

@MainActor enum TurnUndo {
  private struct Preview: Decodable {
    let putBack: Bool
    let files: [String]?
  }

  static func menu(threadId: String, turnId: String) -> [UIMenuElement] {
    guard ChangeUI.live(threadId), AppModel.shared.thread(threadId).meta?.running == false else { return [] }
    return [UIDeferredMenuElement.uncached { done in
      Task {
        let fields = ["type": "changes.turn", "threadId": threadId, "turnId": turnId]
        do {
          let preview = try await AppModel.shared.request(Preview.self, fields)
          guard ChangeUI.live(threadId) else { done([]); return }
          let verb = preview.putBack ? "Put Back" : "Undo"
          let title = "\(verb) Turn Changes"
          done([UIAction(title: title + "…", image: Tabler.image("restore"), attributes: .destructive) { _ in
            guard let chat = AppNavigation.current?.topViewController as? ChatController,
              chat.threadId == threadId, ChangeUI.live(threadId) else { return }
            let detail = preview.putBack ? "Put the changes from this turn back in your files."
              : "Remove this turn’s changes from your files. The chat stays as it is."
            let paths = preview.files ?? []
            let names = paths.prefix(12).joined(separator: "\n") + (paths.count > 12 ? "\nAnd \(paths.count - 12) more files." : "")
            chat.confirmChange(title + "?", names.isEmpty ? detail : detail + "\n\n" + names, verb) {
              guard ChangeUI.live(threadId) else {
                chat.showProblem("Nothing was sent. Reconnect and try again.")
                return
              }
              var action = fields
              action["type"] = preview.putBack ? "changes.putBack" : "changes.undoTurn"
              AppModel.shared.perform(action) { [weak chat] message in
                guard !preview.putBack, message.contains("These files changed after this edit block")
                  || message.contains("This edit block changed.") else {
                  chat?.showProblem(message)
                  return
                }
                let alert = UIAlertController(title: "Can’t undo", message: "The files changed. Nothing was undone. Review the changes and try again.", preferredStyle: .alert)
                alert.addAction(UIAlertAction(title: "OK", style: .cancel))
                chat?.present(alert, animated: true)
              }
            }
          }])
        } catch { done([]) }
      }
    }]
  }
}
