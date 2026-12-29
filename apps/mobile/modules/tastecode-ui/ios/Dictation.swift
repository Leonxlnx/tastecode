import AVFoundation
import Accelerate
import Speech
import UIKit

/// The tap runs on the audio thread. Convert into an owned buffer before handing it to Speech.
private final class SpeechInput: @unchecked Sendable {
  let converter: AVAudioConverter
  let stream: AsyncStream<AnalyzerInput>.Continuation
  let level: @Sendable (CGFloat) -> Void

  init(_ converter: AVAudioConverter, _ stream: AsyncStream<AnalyzerInput>.Continuation,
    level: @escaping @Sendable (CGFloat) -> Void) {
    self.converter = converter
    self.stream = stream
    self.level = level
  }

  func accept(_ buffer: AVAudioPCMBuffer) {
    if let samples = buffer.floatChannelData?[0], buffer.frameLength > 0 {
      var rms: Float = 0
      vDSP_rmsqv(samples, 1, &rms, vDSP_Length(buffer.frameLength))
      level(min(1, CGFloat(sqrt(rms) * 2.5)))
    }
    let format = converter.outputFormat
    let frames = ceil(Double(buffer.frameLength) * format.sampleRate / buffer.format.sampleRate)
    guard let output = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(frames) + 32)
    else { return }
    var consumed = false
    let status = converter.convert(to: output, error: nil) { _, flag in
      if consumed { flag.pointee = .noDataNow; return nil }
      consumed = true
      flag.pointee = .haveData
      return buffer
    }
    if status == .error { stream.finish(); return }
    if output.frameLength > 0 { stream.yield(AnalyzerInput(buffer: output)) }
  }
}

@MainActor
final class Dictation: UIButton {
  var availabilityChanged: () -> Void = {}
  var changed: () -> Void = {}
  var problem: (String) -> Void = { _ in }
  private weak var field: UITextView?
  private var locale: Locale?
  private var work: Task<Void, Never>?
  private var engine: AVAudioEngine?
  private var analyzer: SpeechAnalyzer?
  private var input: AsyncStream<AnalyzerInput>.Continuation?
  private var ownsSession = false
  private var segment = NSRange()
  private var cursor = NSRange()
  private var updating = false
  private var run = UUID()
  private let spinner = UIActivityIndicatorView(style: .medium)
  private let meter = UIView()
  var active: Bool { work != nil }
  var available: Bool { locale != nil }

  init(field: UITextView) {
    self.field = field
    super.init(frame: .zero)
    isHidden = true
    meter.backgroundColor = .systemRed.withAlphaComponent(0.23)
    meter.isUserInteractionEnabled = false
    meter.layer.cornerRadius = 20
    meter.frame = CGRect(x: 2, y: 2, width: 40, height: 40)
    meter.isHidden = true
    insertSubview(meter, at: 0)
    spinner.isUserInteractionEnabled = false
    addPinned(spinner)
    addAction(UIAction { [weak self] _ in self?.toggle() }, for: .touchUpInside)
    let center = NotificationCenter.default
    for name in [AVAudioSession.interruptionNotification, AVAudioSession.routeChangeNotification,
      AVAudioSession.mediaServicesWereResetNotification, UIApplication.didEnterBackgroundNotification] {
      center.addObserver(self, selector: #selector(interrupted), name: name, object: nil)
    }
    center.addObserver(self, selector: #selector(check), name: UIApplication.didBecomeActiveNotification, object: nil)
    center.addObserver(self, selector: #selector(check), name: UITextInputMode.currentInputModeDidChangeNotification, object: nil)
    paint()
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  @objc func check() {
    guard !active else { return }
    let language = field?.textInputMode?.primaryLanguage
    let preferred = language.map { Locale(identifier: $0) } ?? Locale.current
    Task { [weak self] in
      let supported = SpeechTranscriber.isAvailable && AVAudioApplication.shared.recordPermission != .denied
      let match = supported ? await SpeechTranscriber.supportedLocale(equivalentTo: preferred) : nil
      guard let self, !self.active else { return }
      self.locale = match
      self.availabilityChanged()
    }
  }

  private func paint() {
    let listening = engine?.isRunning == true
    accessibilityLabel = listening ? "Stop dictation" : active ? "Cancel dictation" : deviceCopy("Dictate on this iPhone")
    tintColor = listening ? .systemRed : .secondaryLabel
    meter.isHidden = !listening
    spinner.setAnimating(active && !listening)
    setImage(active && !listening ? nil : Tabler.image(listening ? "player-stop-filled" : "microphone",
      size: listening ? 14 : 21), for: .normal)
    changed()
  }

  private func toggle() {
    if active { stop(); return }
    guard let locale, let field else { return }
    field.becomeFirstResponder()
    segment = field.selectedRange
    cursor = segment
    let id = UUID()
    run = id
    work = Task { [weak self] in
      let module = SpeechTranscriber(locale: locale, transcriptionOptions: [],
        reportingOptions: [.volatileResults], attributeOptions: [])
      do {
        guard await AVAudioApplication.requestRecordPermission() else {
          throw ActionError(message: "Allow microphone access in Settings or type your message.")
        }
        try Task.checkCancellation()
        if await AssetInventory.status(forModules: [module]) != .installed {
          guard let assets = try await AssetInventory.assetInstallationRequest(supporting: [module]) else {
            throw ActionError(message: "Speech for this language is unavailable. Type your message or change keyboards.")
          }
          try Task.checkCancellation()
          try await assets.downloadAndInstall()
        }
        try Task.checkCancellation()
        guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [module]) else {
          throw ActionError(message: "This keyboard language has no speech model. Change keyboards or type your message.")
        }
        let analyzer = SpeechAnalyzer(modules: [module])
        try await analyzer.prepareToAnalyze(in: format)
        try Task.checkCancellation()
        let (stream, continuation) = AsyncStream.makeStream(of: AnalyzerInput.self, bufferingPolicy: .bufferingNewest(32))
        self?.analyzer = analyzer
        self?.input = continuation
        try await analyzer.start(inputSequence: stream)
        try Task.checkCancellation()
        try self?.listen(format, continuation, id)
        for try await result in module.results {
          guard self?.run == id else { return }
          self?.replace(String(result.text.characters), final: result.isFinal)
        }
        if self?.run == id { self?.stop() }
      } catch {
        guard self?.run == id else { return }
        self?.stop()
        self?.check()
        self?.problem((error as? ActionError)?.message ??
          "On-device dictation is unavailable. Check your language download or type your message.")
      }
    }
    paint()
  }

  private func listen(_ format: AVAudioFormat, _ stream: AsyncStream<AnalyzerInput>.Continuation, _ id: UUID) throws {
    let session = AVAudioSession.sharedInstance()
    try session.setCategory(.record, mode: .measurement)
    try session.setActive(true)
    ownsSession = true
    let engine = AVAudioEngine()
    let node = engine.inputNode
    let source = node.outputFormat(forBus: 0)
    guard source.sampleRate > 0, source.channelCount > 0,
      let converter = AVAudioConverter(from: source, to: format)
    else { throw ActionError(message: "No microphone is available. Type your message or reconnect your microphone.") }
    let tap = SpeechInput(converter, stream) { [weak self] level in
      DispatchQueue.main.async {
        guard let self, self.run == id else { return }
        let scale = 0.55 + 0.45 * level
        self.meter.alpha = 0.4 + level * 0.6
        if !UIAccessibility.isReduceMotionEnabled {
          self.meter.transform = CGAffineTransform(scaleX: scale, y: scale)
        }
      }
    }
    self.engine = engine
    node.installTap(onBus: 0, bufferSize: 2048, format: source, block: Self.callback(tap))
    try engine.start()
    paint()
  }

  nonisolated private static func callback(_ tap: SpeechInput) -> AVAudioNodeTapBlock {
    { buffer, _ in tap.accept(buffer) }
  }

  private func replace(_ words: String, final: Bool) {
    guard let field, !words.isEmpty, NSMaxRange(segment) <= field.textStorage.length else { return }
    updating = true
    defer { updating = false }
    let current = field.text as NSString
    let left = current.substring(to: segment.location)
    let right = current.substring(from: NSMaxRange(segment))
    let prefix = left.last?.isWhitespace == false && words.first?.isLetter == true ? " " : ""
    let suffix = right.first?.isWhitespace == false && words.last?.isWhitespace == false ? " " : ""
    let text = prefix + words + suffix
    var style = field.typingAttributes
    style[.foregroundColor] = final ? UIColor.label : UIColor.secondaryLabel
    field.textStorage.replaceCharacters(in: segment, with: NSAttributedString(string: text, attributes: style))
    segment.length = text.utf16.count
    field.selectedRange = NSRange(location: NSMaxRange(segment) - suffix.utf16.count, length: 0)
    cursor = field.selectedRange
    if final { segment = cursor }
    field.scrollRangeToVisible(field.selectedRange)
    changed()
  }

  func selectionChanged() {
    if active && !updating && field?.selectedRange != cursor { stop() }
  }

  func userEdited() {
    if !updating { stop() }
  }

  @objc private func interrupted(_ note: Notification) {
    if note.name == AVAudioSession.routeChangeNotification,
      let reason = note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt,
      reason == AVAudioSession.RouteChangeReason.categoryChange.rawValue { return }
    stop()
  }

  func stop() {
    guard active else { return }
    run = UUID()
    work?.cancel()
    work = nil
    engine?.stop()
    engine?.inputNode.removeTap(onBus: 0)
    engine = nil
    input?.finish()
    input = nil
    if let analyzer { Task { await analyzer.cancelAndFinishNow() } }
    analyzer = nil
    if ownsSession {
      try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
      ownsSession = false
    }
    if let field {
      field.textStorage.addAttribute(.foregroundColor, value: UIColor.label,
        range: NSRange(location: 0, length: field.textStorage.length))
      field.typingAttributes[.foregroundColor] = UIColor.label
    }
    paint()
  }
}
