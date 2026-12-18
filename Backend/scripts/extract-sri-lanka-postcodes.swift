import Foundation
import PDFKit
let document = PDFDocument(url: URL(fileURLWithPath: CommandLine.arguments[1]))!
for index in 0..<document.pageCount {
    print("\u{000C}")
    print(document.page(at: index)!.string ?? "")
}
