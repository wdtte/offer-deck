import AppKit
import PDFKit

func fail(_ message:String) -> Never {
    FileHandle.standardError.write(Data(message.utf8))
    exit(1)
}
guard let pdf = PDFDocument(data:FileHandle.standardInput.readDataToEndOfFile()),
      !pdf.isLocked, (1...12).contains(pdf.pageCount) else { fail("请选择未加密的 PDF（1–12 页）") }
let pages = (0..<pdf.pageCount).compactMap { pdf.page(at:$0) }
let ratios = pages.map { page -> CGFloat in
    let r = page.bounds(for:.cropBox)
    return page.rotation % 180 == 0 ? r.height/r.width : r.width/r.height
}
guard ratios.allSatisfy({ $0 > 0 && $0 <= 5 }) else {fail("页面尺寸异常")}
let gap = 24
let margin = 32
let padding = 2 * margin + gap * (pages.count - 1)
let width = min(1440, Int(floor(CGFloat(14980 - padding) / ratios.reduce(0,+))))
guard width >= 650 else {fail("简历过长，请减少页数")}

func canvas(_ height: Int) -> CGContext {
    guard let ctx = CGContext(data: nil, width: width, height: height,
        bitsPerComponent: 8, bytesPerRow: width * 4,
        space: CGColorSpaceCreateDeviceRGB(),
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue)
    else { fail("无法生成图片") }
    ctx.setFillColor(CGColor(gray: 1, alpha: 1))
    ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
    return ctx
}

func render(_ page: PDFPage, ratio: CGFloat) -> CGImage? {
    guard let ref = page.pageRef else { fail("无法读取页面") }
    let height = Int(ceil(CGFloat(width) * ratio))
    let ctx = canvas(height)
    let box = ref.getBoxRect(.cropBox)
    let rotated = ref.rotationAngle % 180 != 0
    let size = rotated ? CGSize(width: box.height, height: box.width) : box.size
    // Apply the pixel scale explicitly, leaving crop offsets and rotation to Quartz.
    let scale = CGFloat(width) / size.width
    ctx.scaleBy(x: scale, y: scale)
    ctx.concatenate(ref.getDrawingTransform(.cropBox, rect: CGRect(origin: .zero, size: size),
                                            rotate: 0, preserveAspectRatio: true))
    ctx.drawPDFPage(ref)
    ctx.flush()
    guard let data = ctx.data, let image = ctx.makeImage() else { fail("无法读取图像") }
    let pixels = data.assumingMemoryBound(to: UInt8.self)
    func hasInk(_ row: Int) -> Bool {
        let start = pixels.advanced(by: row * ctx.bytesPerRow)
        for x in 0..<width {
            let i = x * 4
            if min(start[i], start[i+1], start[i+2]) < 248 { return true }
        }
        return false
    }
    guard let top = (0..<height).first(where: hasInk),
          let bottom = (0..<height).last(where: hasInk) else { return nil }
    guard let crop = image.cropping(to: CGRect(x: 0, y: top, width: width, height: bottom - top + 1))
    else { fail("无法裁剪简历页面") }
    return crop
}

let strips = zip(pages, ratios).compactMap { render($0, ratio: $1) }
guard !strips.isEmpty else { fail("未检测到简历内容") }
let height = strips.reduce(2 * margin + gap * (strips.count - 1)) { $0 + $1.height }
let ctx = canvas(height)
var y = height - margin
for strip in strips {
    y -= strip.height
    ctx.draw(strip, in: CGRect(x: 0, y: y, width: width, height: strip.height))
    y -= gap
}
guard let image=ctx.makeImage(),let jpeg=NSBitmapImageRep(cgImage:image).representation(using:.jpeg,properties:[.compressionFactor:0.88]),jpeg.count<7500000 else {fail("图片过大，请压缩 PDF")}
let result:[String:Any]=["image":jpeg.base64EncodedString(),"text":pages.map{$0.string ?? ""}.joined(separator:"\n\n"),"pages":pages.count]
FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject:result))
