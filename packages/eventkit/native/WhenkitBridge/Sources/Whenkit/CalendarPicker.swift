import AppKit

// Keeps a long list scrolled to its first calendar.
private final class TopClipView: NSClipView {
    override var isFlipped: Bool { true }
}

// Tick calendars, then choose one access level for all of them. Separate levels stay behind a checkbox.
@MainActor final class CalendarPicker: NSView {
    static let width: CGFloat = 380
    static let listHeight: CGFloat = 318

    let all = NSButton(checkboxWithTitle: "All calendars", target: nil, action: nil)
    let boxes: [NSButton]
    let menus: [NSPopUpButton]
    let shared = NSPopUpButton()
    let separate = NSButton(checkboxWithTitle: "Different access per calendar", target: nil, action: nil)
    let example = NSTextField(labelWithString: "")
    private let caption = NSTextField(labelWithString: "It can see")
    var changed: (Int) -> Void = { _ in }

    // Zero is Off. Other values are positions in Consent.levels, starting at one.
    var levels: [Int] {
        zip(boxes, menus).map { box, menu in
            box.state == .on ? (separate.state == .on ? menu : shared).indexOfSelectedItem + 1 : 0
        }
    }

    init(_ calendars: [String], rows: [Consent.Row]? = nil, levels: [Int], level: Int) {
        let rows = rows?.count == calendars.count ? rows! : calendars.map { Consent.Row(group: "", name: $0, color: nil) }
        let hasColors = rows.contains { $0.color != nil }
        boxes = zip(calendars, rows).map { label, row in
            let box = NSButton(checkboxWithTitle: row.name, target: nil, action: nil)
            if hasColors { box.attributedTitle = Self.title(row.name, color: row.color) }
            box.lineBreakMode = .byTruncatingMiddle
            box.toolTip = label
            box.setAccessibilityLabel(label)
            box.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
            return box
        }
        menus = calendars.map { label in
            let menu = NSPopUpButton()
            menu.isBordered = false
            menu.controlSize = .small
            menu.font = .systemFont(ofSize: NSFont.smallSystemFontSize)
            menu.setAccessibilityLabel("Access for \(label)")
            return menu
        }
        super.init(frame: .zero)
        let used = Set(levels.filter { $0 > 0 })
        for menu in menus + [shared] { menu.addItems(withTitles: Consent.levels.map(\.title)) }
        shared.selectItem(at: used.count == 1 ? used.first! - 1 : level)
        shared.setAccessibilityLabel("Access for the selected calendars")
        separate.state = used.count > 1 ? .on : .off
        for (index, level) in levels.enumerated() {
            boxes[index].state = level > 0 ? .on : .off
            menus[index].selectItem(at: level > 0 ? level - 1 : shared.indexOfSelectedItem)
        }
        all.allowsMixedState = true
        all.target = self
        all.action = #selector(toggleAll)
        separate.target = self
        separate.action = #selector(toggleSeparate)
        for control in boxes + menus + [shared] as [NSControl] {
            control.target = self
            control.action = #selector(refresh)
        }
        arrange(rows.map(\.group))
        refresh()
    }

    required init?(coder: NSCoder) { nil }

    // The same colors as Apple Calendar, so people recognize a calendar before reading it.
    private static func title(_ name: String, color: String?) -> NSAttributedString {
        let value = color.flatMap { Int($0.dropFirst(), radix: 16) }
        let fill = value.map {
            NSColor(srgbRed: CGFloat($0 >> 16 & 255) / 255, green: CGFloat($0 >> 8 & 255) / 255,
                    blue: CGFloat($0 & 255) / 255, alpha: 1)
        } ?? .tertiaryLabelColor
        let dot = NSTextAttachment()
        dot.image = NSImage(size: NSSize(width: 9, height: 9), flipped: false) { rect in
            fill.setFill()
            NSBezierPath(ovalIn: rect).fill()
            return true
        }
        dot.bounds = NSRect(x: 0, y: 0, width: 9, height: 9)
        let style = NSMutableParagraphStyle()
        style.lineBreakMode = .byTruncatingMiddle
        let title = NSMutableAttributedString(attachment: dot)
        title.append(NSAttributedString(string: "  " + name))
        title.addAttributes([.font: NSFont.systemFont(ofSize: NSFont.systemFontSize), .paragraphStyle: style,
                             .foregroundColor: NSColor.labelColor], range: NSRange(location: 0, length: title.length))
        return title
    }

    @objc private func toggleAll() {
        let state: NSControl.StateValue = boxes.allSatisfy { $0.state == .on } ? .off : .on
        for box in boxes { box.state = state }
        refresh()
    }

    @objc private func toggleSeparate() {
        // Start from the shared level so turning this on changes nothing by itself.
        for menu in menus { menu.selectItem(at: shared.indexOfSelectedItem) }
        refresh()
    }

    @objc private func refresh() {
        let count = boxes.filter { $0.state == .on }.count
        all.state = count == 0 ? .off : count == boxes.count ? .on : .mixed
        let split = separate.state == .on
        for (box, menu) in zip(boxes, menus) { menu.isHidden = !split || box.state != .on }
        // One shared level would be wrong here, so the hint takes its place.
        shared.isHidden = split
        caption.isHidden = split
        example.frame.origin.y = shared.frame.minY + (split ? 6 : 30)
        example.stringValue = split
            ? "Choose access next to each calendar."
            : "Example: " + Consent.levels[shared.indexOfSelectedItem].example
        changed(count)
    }

    private func arrange(_ groups: [String]) {
        let grid = NSGridView()
        var names = [String]()
        for group in groups where !names.contains(group) { names.append(group) }
        for name in names {
            if names.count > 1 {
                let header = NSTextField(labelWithString: name)
                header.font = .systemFont(ofSize: NSFont.smallSystemFontSize, weight: .semibold)
                header.textColor = .secondaryLabelColor
                let row = grid.addRow(with: [header])
                if name != names[0] { row.topPadding = 6 }
            }
            for index in groups.indices where groups[index] == name {
                grid.addRow(with: [boxes[index], menus[index]])
            }
        }
        grid.rowSpacing = 7
        grid.rowAlignment = .firstBaseline
        grid.column(at: 0).width = Self.width - 146
        grid.column(at: 1).width = 110
        grid.column(at: 1).xPlacement = .trailing
        grid.column(at: 0).leadingPadding = 10
        grid.row(at: 0).topPadding = 8
        grid.row(at: grid.numberOfRows - 1).bottomPadding = 8
        grid.frame.size = grid.fittingSize
        let height = min(grid.frame.height + 2, Self.listHeight)
        let scroll = NSScrollView()
        scroll.contentView = TopClipView()
        scroll.drawsBackground = false
        // A list can end exactly between two rows, so always show that there is more.
        scroll.hasVerticalScroller = grid.frame.height > height
        scroll.scrollerStyle = .legacy
        scroll.documentView = grid
        let frame = NSBox()
        frame.boxType = .custom
        frame.cornerRadius = 8
        frame.borderColor = .separatorColor
        frame.contentViewMargins = .zero
        frame.contentView = scroll

        example.textColor = .secondaryLabelColor
        example.font = .systemFont(ofSize: NSFont.smallSystemFontSize)
        var y: CGFloat = 0
        func place(_ view: NSView, x: CGFloat = 0, width: CGFloat = CalendarPicker.width, height: CGFloat, gap: CGFloat) {
            view.frame = NSRect(x: x, y: y, width: width, height: height)
            addSubview(view)
            y += height + gap
        }
        // Rows go in reading order, which is also the Tab order.
        if boxes.count > 1 { place(all, x: 11, width: Self.width - 11, height: 20, gap: 6) }
        place(frame, height: height, gap: 12)
        caption.frame = NSRect(x: 0, y: y + 4, width: 72, height: 18)
        addSubview(caption)
        place(shared, x: 72, width: 150, height: 26, gap: 4)
        place(example, height: 16, gap: boxes.count > 1 ? 10 : 0)
        if boxes.count > 1 { place(separate, height: 20, gap: 0) }
        self.frame.size = NSSize(width: Self.width, height: y)
    }

    override var isFlipped: Bool { true }
}
