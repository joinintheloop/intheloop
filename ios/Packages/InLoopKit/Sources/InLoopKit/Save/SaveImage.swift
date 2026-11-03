import Foundation
import ImageIO
import UniformTypeIdentifiers

/// Turns whatever picture was shared (a HEIC from Photos, a PNG screenshot, a huge JPEG) into a
/// JPEG of at most `SaveLimits.imageBytes`, upright, without its location or other metadata.
/// ImageIO only: it decodes straight to the smaller size, so a 48-megapixel photo never sits
/// whole in a share extension's small memory.
public enum SaveImage {
    /// Longest sides tried, largest first, and the JPEG qualities tried at each.
    /// The small ones are only reached for a tight limit (a picture sent through Connect).
    static let sides = [SaveLimits.imagePixels, 1600, 1280, 1024, 800, 640, 480, 360]
    static let qualities: [Double] = [0.82, 0.7, 0.55]

    /// A JPEG within `maxBytes`, or nil when the data isn't a picture ImageIO can read.
    /// `maxPixel` caps the longest side (a screenshot for Claude keeps 1600, ADR-081).
    public static func jpeg(from data: Data, maxBytes: Int = SaveLimits.imageBytes, maxPixel: Int = SaveLimits.imagePixels) -> Data? {
        guard let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary),
              CGImageSourceGetCount(source) > 0 else { return nil }
        let (w, h) = pixelSize(source)
        let longest = max(w, h)
        for side in sides where side <= maxPixel {
            // Never upscale: a small picture is tried at its own size, once.
            let target = longest > 0 ? min(side, longest) : side
            guard let image = thumbnail(source, maxPixel: target) else { return nil }
            for q in qualities {
                if let out = encode(image, quality: q), out.count <= maxBytes { return out }
            }
            if target < side { break }
        }
        // Still too big at the smallest size (a pathological picture): the smallest one, if it fits.
        guard let image = thumbnail(source, maxPixel: sides.last!), let out = encode(image, quality: 0.4), out.count <= maxBytes else { return nil }
        return out
    }

    /// A small preview (for the sheet's thumbnail), as a CGImage.
    public static func preview(from data: Data, maxPixel: Int = 400) -> CGImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
        return thumbnail(source, maxPixel: maxPixel)
    }

    /// Width and height of the first frame, as stored (before EXIF orientation).
    public static func pixelSize(of data: Data) -> (Int, Int)? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
        let s = pixelSize(source)
        return s.0 > 0 ? s : nil
    }

    static func pixelSize(_ source: CGImageSource) -> (Int, Int) {
        let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any]
        let w = (props?[kCGImagePropertyPixelWidth] as? NSNumber)?.intValue ?? 0
        let h = (props?[kCGImagePropertyPixelHeight] as? NSNumber)?.intValue ?? 0
        return (w, h)
    }

    private static func thumbnail(_ source: CGImageSource, maxPixel: Int) -> CGImage? {
        CGImageSourceCreateThumbnailAtIndex(source, 0, [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true, // upright, whatever the EXIF says
            kCGImageSourceThumbnailMaxPixelSize: maxPixel,
            kCGImageSourceShouldCacheImmediately: true,
        ] as CFDictionary)
    }

    private static func encode(_ image: CGImage, quality: Double) -> Data? {
        let out = NSMutableData()
        guard let dest = CGImageDestinationCreateWithData(out, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
        // No metadata is copied: a thumbnail carries none, so no location leaves the phone.
        CGImageDestinationAddImage(dest, image, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
        guard CGImageDestinationFinalize(dest) else { return nil }
        return out as Data
    }
}
