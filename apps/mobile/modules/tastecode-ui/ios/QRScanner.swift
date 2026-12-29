import AVFoundation
import UIKit

/// The camera, looking for the pairing code. Reports each new code once, and
/// "denied" or "no_camera" when it cannot look.
final class ScannerUIView: UIView, AVCaptureMetadataOutputObjectsDelegate {
  var onCode: (String) -> Void = { _ in }
  var onUnavailable: (String) -> Void = { _ in }
  private let session = AVCaptureSession()
  private let sessionQueue = DispatchQueue(label: "dev.tastecode.scanner")
  private var reading = false
  private var camera: AVCaptureDevice?
  var hasTorch: Bool { camera?.hasTorch == true }

  func setTorch(_ enabled: Bool) {
    guard let camera, camera.hasTorch else { return }
    sessionQueue.async {
      guard camera.isTorchAvailable, (try? camera.lockForConfiguration()) != nil else { return }
      defer { camera.unlockForConfiguration() }
      camera.torchMode = enabled ? .on : .off
    }
  }

  override class var layerClass: AnyClass { AVCaptureVideoPreviewLayer.self }
  private var previewLayer: AVCaptureVideoPreviewLayer { layer as! AVCaptureVideoPreviewLayer }

  func start() {
    backgroundColor = .black
    previewLayer.session = session
    previewLayer.videoGravity = .resizeAspectFill
    guard AVCaptureDevice.authorizationStatus(for: .video) == .authorized else {
      onUnavailable("denied")
      return
    }
    configure()
  }

  func stop() {
    reading = false
    setTorch(false)
    sessionQueue.async { [session] in
      if session.isRunning { session.stopRunning() }
    }
  }

  private func configure() {
    guard let device = AVCaptureDevice.default(for: .video),
      let input = try? AVCaptureDeviceInput(device: device),
      session.canAddInput(input)
    else {
      onUnavailable("no_camera")
      return
    }
    let output = AVCaptureMetadataOutput()
    session.beginConfiguration()
    session.addInput(input)
    guard session.canAddOutput(output) else {
      session.commitConfiguration()
      onUnavailable("no_camera")
      return
    }
    session.addOutput(output)
    output.setMetadataObjectsDelegate(self, queue: .main)
    output.metadataObjectTypes = [.qr]
    session.commitConfiguration()
    camera = device
    reading = true
    sessionQueue.async { [session] in session.startRunning() }
  }

  func metadataOutput(
    _ output: AVCaptureMetadataOutput,
    didOutput metadataObjects: [AVMetadataObject],
    from connection: AVCaptureConnection
  ) {
    guard reading, let code = (metadataObjects.first as? AVMetadataMachineReadableCodeObject)?.stringValue
    else { return }
    reading = false
    onCode(code)
  }
}
