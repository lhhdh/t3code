import ExpoModulesCore
import Photos
import UIKit

/// PhotoKit-backed "recent screenshot" lookup for the composer.
///
/// expo-media-library only hands back `localUri`, which is absent for screenshots still
/// uploading to iCloud and for limited-library assets. PhotoKit can always render a
/// thumbnail and export the original, so the suggestion works in those cases too.
public final class T3RecentPhotoModule: Module {
  private let observer = T3PhotoLibraryObserver()
  private var observing = false

  public func definition() -> ModuleDefinition {
    Name("T3RecentPhoto")
    Events("onChange")

    AsyncFunction("latestScreenshot") { (windowMs: Double) -> [String: Any]? in
      guard await Self.ensureAccess() else { return nil }
      guard let asset = Self.latestAsset(windowMs: windowMs) else { return nil }
      var payload: [String: Any] = [
        "id": asset.localIdentifier,
        "width": asset.pixelWidth,
        "height": asset.pixelHeight,
      ]
      if let thumbnail = await Self.thumbnailUri(for: asset) {
        payload["thumbnailUri"] = thumbnail
      }
      return payload
    }

    AsyncFunction("attach") { (id: String) -> [String: Any]? in
      guard await Self.ensureAccess() else { return nil }
      let assets = PHAsset.fetchAssets(withLocalIdentifiers: [id], options: nil)
      guard let asset = assets.firstObject else { return nil }
      return await Self.export(asset)
    }

    OnStartObserving {
      guard !self.observing else { return }
      self.observing = true
      self.observer.onChange = { [weak self] in self?.sendEvent("onChange", [:]) }
      PHPhotoLibrary.shared().register(self.observer)
      NotificationCenter.default.addObserver(
        self.observer,
        selector: #selector(T3PhotoLibraryObserver.didBecomeActive),
        name: UIApplication.didBecomeActiveNotification,
        object: nil
      )
    }

    OnStopObserving {
      guard self.observing else { return }
      self.observing = false
      PHPhotoLibrary.shared().unregisterChangeObserver(self.observer)
      NotificationCenter.default.removeObserver(self.observer)
      self.observer.onChange = nil
    }
  }

  private static func ensureAccess() async -> Bool {
    switch PHPhotoLibrary.authorizationStatus(for: .readWrite) {
    case .authorized, .limited:
      return true
    case .denied, .restricted:
      return false
    case .notDetermined:
      let status = await withCheckedContinuation { continuation in
        PHPhotoLibrary.requestAuthorization(for: .readWrite) { continuation.resume(returning: $0) }
      }
      return status == .authorized || status == .limited
    @unknown default:
      return false
    }
  }

  /// The newest image inside the window, screenshot or camera photo alike.
  private static func latestAsset(windowMs: Double) -> PHAsset? {
    let cutoff = Date().addingTimeInterval(-windowMs / 1000)
    let options = PHFetchOptions()
    options.sortDescriptors = [NSSortDescriptor(key: "creationDate", ascending: false)]
    options.fetchLimit = 50
    let assets = PHAsset.fetchAssets(with: .image, options: options)
    var latest: PHAsset?
    assets.enumerateObjects { asset, _, stop in
      guard let created = asset.creationDate, created >= cutoff else {
        stop.pointee = true
        return
      }
      latest = asset
      stop.pointee = true
    }
    return latest
  }

  private static func thumbnailUri(for asset: PHAsset) async -> String? {
    let size = CGSize(width: 160, height: 160)
    let image: UIImage? = await withCheckedContinuation { continuation in
      var resumed = false
      let options = PHImageRequestOptions()
      options.deliveryMode = .highQualityFormat
      options.resizeMode = .fast
      options.isNetworkAccessAllowed = true
      PHImageManager.default().requestImage(for: asset, targetSize: size, contentMode: .aspectFill, options: options) { image, info in
        // Opportunistic delivery can call back twice; only the final one is useful.
        let degraded = (info?[PHImageResultIsDegradedKey] as? Bool) ?? false
        guard !resumed, !degraded else { return }
        resumed = true
        continuation.resume(returning: image)
      }
    }
    guard let image, let data = image.jpegData(compressionQuality: 0.8) else { return nil }
    let directory = cacheDirectory()
    // A fixed filename makes every refresh reuse the same URI, and the image cache then
    // keeps painting the first thumbnail forever. Name each render after its asset.
    let stamp = Int(Date().timeIntervalSince1970 * 1000)
    let url = directory.appendingPathComponent("recent-thumb-\(stamp).jpg")
    if let stale = try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil) {
      for file in stale where file.lastPathComponent.hasPrefix("recent-thumb-") && file != url {
        try? FileManager.default.removeItem(at: file)
      }
    }
    do {
      try data.write(to: url, options: .atomic)
      return url.absoluteString
    } catch {
      return nil
    }
  }

  private static func export(_ asset: PHAsset) async -> [String: Any]? {
    let data: Data? = await withCheckedContinuation { continuation in
      var resumed = false
      let options = PHImageRequestOptions()
      options.deliveryMode = .highQualityFormat
      options.isNetworkAccessAllowed = true
      options.version = .current
      PHImageManager.default().requestImageDataAndOrientation(for: asset, options: options) { data, _, _, _ in
        guard !resumed else { return }
        resumed = true
        continuation.resume(returning: data)
      }
    }
    guard let data else { return nil }
    let filename = PHAssetResource.assetResources(for: asset).first?.originalFilename ?? "recent-photo.jpg"
    let url = cacheDirectory().appendingPathComponent(filename)
    do {
      try data.write(to: url, options: .atomic)
      return ["uri": url.absoluteString, "filename": filename, "mimeType": mimeType(for: filename)]
    } catch {
      return nil
    }
  }

  private static func cacheDirectory() -> URL {
    let base = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
    let directory = base.appendingPathComponent("recent-photo", isDirectory: true)
    try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    return directory
  }

  private static func mimeType(for filename: String) -> String {
    switch (filename as NSString).pathExtension.lowercased() {
    case "png": return "image/png"
    case "heic", "heif": return "image/heic"
    case "gif": return "image/gif"
    default: return "image/jpeg"
    }
  }
}

private final class T3PhotoLibraryObserver: NSObject, PHPhotoLibraryChangeObserver {
  var onChange: (() -> Void)?

  func photoLibraryDidChange(_ changeInstance: PHChange) {
    onChange?()
  }

  @objc func didBecomeActive() {
    // The library observer does not deliver changes made while the app was suspended.
    onChange?()
  }
}
