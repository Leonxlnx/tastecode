import UIKit

extension UIView {
  /// Sets `isHidden` only when it changes. A UIStackView counts each hide of an
  /// arranged subview made while an animation runs, so a view hidden again while
  /// already hidden stayed hidden after it was shown: a pinned chat lost its pin.
  /// Cells set their state on every redraw, animated or not, so every hide goes here.
  func setHiddenIfChanged(_ hidden: Bool) {
    if isHidden != hidden { isHidden = hidden }
  }
}

extension UIActivityIndicatorView {
  /// Starts or stops only on a change: one that hides when stopped sets
  /// `isHidden` on every call, as `setHiddenIfChanged` guards against.
  func setAnimating(_ animating: Bool) {
    if animating {
      if !isAnimating { startAnimating() }
    } else if isAnimating {
      stopAnimating()
    } else if hidesWhenStopped {
      setHiddenIfChanged(true)
    }
  }
}
