import AppKit

// Keeps a long list scrolled to its first row.
final class TopClipView: NSClipView {
    override var isFlipped: Bool { true }
}

// Several suggested events, each with a checkbox. Nothing is shortened, because all of it gets saved.
@MainActor final class EventList: NSView {
    static let width: CGFloat = 380
    static let tallest: CGFloat = 340

    let boxes: [NSButton]
    let facts: [NSTextField]
    var changed: (Int) -> Void = { _ in }
    var chosen: Set<Int> { Set(boxes.indices.filter { boxes[$0].state == .on }) }

    init(_ events: [(title: String, facts: [String])]) {
        let text = Self.width - 60
        boxes = events.map { event in
            let box = NSButton(checkboxWithTitle: event.title, target: nil, action: nil)
            box.state = .on
            box.font = .systemFont(ofSize: NSFont.systemFontSize, weight: .medium)
            box.cell?.wraps = true
            box.setAccessibilityHelp(event.facts.joined(separator: ", "))
            box.widthAnchor.constraint(equalToConstant: text + 20).isActive = true
            return box
        }
        facts = events.map { event in
            let label = NSTextField(wrappingLabelWithString: event.facts.joined(separator: "\n"))
            label.font = .systemFont(ofSize: NSFont.smallSystemFontSize)
            label.textColor = .secondaryLabelColor
            label.isSelectable = false
            label.preferredMaxLayoutWidth = text
            return label
        }
        super.init(frame: .zero)
        let rows = NSStackView()
        rows.orientation = .vertical
        rows.alignment = .leading
        rows.spacing = 12
        rows.edgeInsets = NSEdgeInsets(top: 10, left: 10, bottom: 10, right: 10)
        for (box, label) in zip(boxes, facts) {
            box.target = self
            box.action = #selector(refresh)
            let details = NSStackView(views: [label])
            details.edgeInsets = NSEdgeInsets(top: 0, left: 20, bottom: 0, right: 0)
            let row = NSStackView(views: [box, details])
            row.orientation = .vertical
            row.alignment = .leading
            row.spacing = 2
            rows.addArrangedSubview(row)
        }
        rows.frame.size = NSSize(width: Self.width - 20, height: rows.fittingSize.height)
        let height = min(rows.frame.height + 2, Self.tallest)
        let scroll = NSScrollView()
        scroll.contentView = TopClipView()
        scroll.drawsBackground = false
        // Always show that there is more, because every event in the list gets added.
        scroll.hasVerticalScroller = rows.frame.height > height
        scroll.scrollerStyle = .legacy
        scroll.documentView = rows
        let frame = NSBox()
        frame.boxType = .custom
        frame.cornerRadius = 8
        frame.borderColor = .separatorColor
        frame.contentViewMargins = .zero
        frame.contentView = scroll
        frame.frame = NSRect(x: 0, y: 0, width: Self.width, height: height)
        addSubview(frame)
        self.frame.size = frame.frame.size
    }

    required init?(coder: NSCoder) { nil }

    @objc private func refresh() { changed(chosen.count) }
}
