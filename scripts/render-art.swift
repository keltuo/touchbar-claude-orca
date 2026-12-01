// Renders the plugin's icon, cover and screenshots into docs/images with the Touchbar Claude app's
// own drawing code (mascot, agents page, commands page), so they show what the app really draws.
// The Touch Bar buttons and the page switcher, which macOS draws, are drawn in the same style.
// Run it through scripts/render-art.sh.
import Cocoa

// Stats.swift's StatsView names the app's StatusModel (main.swift, which also starts the app).
// Only StatsRenderer is drawn here, so this stands in for it.
final class StatusModel {
    func scene() -> Scene { Scene(mood: .idle, t: 0, title: "", subtitle: "") }
    func detailInfo() -> (SessionDetails?, Limits?) { (nil, nil) }
    func accountUsage() -> AccountUsage? { nil }
}

let args = CommandLine.arguments
let out = URL(fileURLWithPath: args[1])
let statusBarShot = args.count > 2 ? args[2] : nil
let W: CGFloat = 1600, H: CGFloat = 1000

func png(_ w: Int, _ h: Int, _ name: String, _ draw: (CGContext) -> Void) {
    let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: w, pixelsHigh: h, bitsPerSample: 8, samplesPerPixel: 4,
                               hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    let ctx = NSGraphicsContext(bitmapImageRep: rep)!
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(cgContext: ctx.cgContext, flipped: true)   // y down, like the Touch Bar views
    let c = ctx.cgContext
    c.translateBy(x: 0, y: CGFloat(h)); c.scaleBy(x: 1, y: -1)
    draw(c)
    NSGraphicsContext.restoreGraphicsState()
    try! rep.representation(using: .png, properties: [:])!.write(to: out.appendingPathComponent(name))
    print("wrote \(name)")
}

// The palette of the project's website.
let bg = CGColor(srgbRed: 0.043, green: 0.043, blue: 0.047, alpha: 1)      // #0b0b0c
let panel = CGColor(srgbRed: 0.082, green: 0.082, blue: 0.090, alpha: 1)   // #151517
let line = CGColor(srgbRed: 0.165, green: 0.165, blue: 0.180, alpha: 1)    // #2a2a2e

func rounded(_ c: CGContext, _ r: CGRect, _ radius: CGFloat, fill: CGColor, stroke: CGColor? = nil) {
    let p = CGPath(roundedRect: r, cornerWidth: radius, cornerHeight: radius, transform: nil)
    c.addPath(p); c.setFillColor(fill); c.fillPath()
    if let s = stroke { c.addPath(p); c.setStrokeColor(s); c.setLineWidth(2); c.strokePath() }
}

func text(_ s: String, _ size: CGFloat, _ weight: NSFont.Weight, _ alpha: CGFloat, y: CGFloat, x: CGFloat? = nil) {
    let a = NSAttributedString(string: s, attributes: [.font: NSFont.systemFont(ofSize: size, weight: weight),
                                                       .foregroundColor: NSColor(white: 1, alpha: alpha)])
    a.draw(at: NSPoint(x: x ?? (W - a.size().width) / 2, y: y))
}

func headline(_ title: String, _ sub: String) {
    text(title, 72, .bold, 1, y: 190)
    text(sub, 32, .medium, 0.6, y: 300)
}

// MARK: The Touch Bar

let pageW: CGFloat = 504, navW: CGFloat = 148, gap: CGFloat = 8, s: CGFloat = 2.2

/// The page switcher on the right of the bar, the fourth segment selected or not.
func nav(_ c: CGContext, selected: Int) {
    rounded(c, CGRect(x: 0, y: 0, width: navW, height: 30), 6, fill: CGColor(gray: 1, alpha: 0.16))
    let seg = navW / 4
    rounded(c, CGRect(x: seg * CGFloat(selected) + 1, y: 1, width: seg - 2, height: 28), 5, fill: CGColor(gray: 1, alpha: 0.34))
    for i in 0..<4 {
        let r = CGRect(x: seg * CGFloat(i), y: 0, width: seg, height: 30)
        switch i {
        case 0:
            Renderer.draw(c, bounds: CGRect(x: r.midX - 11, y: 6, width: 26, height: 18),
                          scene: Scene(mood: .idle, t: 0, title: "", subtitle: ""), compact: true)
        case 2:
            let a = NSAttributedString(string: "/", attributes: [.font: NSFont.systemFont(ofSize: 17, weight: .semibold), .foregroundColor: NSColor.white])
            a.draw(at: NSPoint(x: r.midX - a.size().width / 2, y: r.midY - a.size().height / 2))
        default:
            let name = i == 1 ? "square.stack.3d.up.fill" : "chart.bar.fill"
            let conf = NSImage.SymbolConfiguration(pointSize: 13, weight: .semibold).applying(.init(paletteColors: [.white]))
            if let img = NSImage(systemSymbolName: name, accessibilityDescription: nil)?.withSymbolConfiguration(conf) {
                let z = img.size
                img.draw(in: CGRect(x: r.midX - z.width / 2, y: r.midY - z.height / 2, width: z.width, height: z.height),
                         from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
            }
        }
    }
}

/// A MacBook-style strip with the Touch Bar in it; `page` draws into 504 × 30 points.
func touchBar(_ c: CGContext, y: CGFloat, selected: Int, page: (CGContext) -> Void) {
    let contentW = (pageW + gap + navW) * s
    let x0 = (W - contentW) / 2
    rounded(c, CGRect(x: x0 - 44, y: y - 38, width: contentW + 88, height: 30 * s + 76), 28, fill: panel, stroke: line)
    rounded(c, CGRect(x: x0 - 16, y: y - 12, width: contentW + 32, height: 30 * s + 24), 14, fill: CGColor(gray: 0, alpha: 1))
    c.saveGState()
    c.translateBy(x: x0, y: y); c.scaleBy(x: s, y: s)
    page(c)
    c.translateBy(x: pageW + gap, y: 0)
    nav(c, selected: selected)
    c.restoreGState()
}

/// A Touch Bar button (macOS draws these; same size, corner and colours).
func button(_ c: CGContext, _ title: String, x: CGFloat, color: CGColor) -> CGFloat {
    let a = NSAttributedString(string: title, attributes: [.font: NSFont.systemFont(ofSize: 13, weight: .semibold), .foregroundColor: NSColor.white])
    let w = a.size().width + 26
    rounded(c, CGRect(x: x, y: 0, width: w, height: 30), 6, fill: color)
    a.draw(at: NSPoint(x: x + 13, y: 15 - a.size().height / 2))
    return w
}

func drawItems(_ c: CGContext, _ views: [(NSView, CGFloat)]) {
    var x: CGFloat = 0
    for (v, w) in views {
        c.saveGState(); c.translateBy(x: x, y: 0)
        v.draw(v.bounds)
        c.restoreGState()
        x += w + 6
    }
}

// MARK: Icon and cover

png(256, 256, "icon.png") { c in
    rounded(c, CGRect(x: 8, y: 8, width: 240, height: 240), 52, fill: CGColor(srgbRed: 0.09, green: 0.09, blue: 0.10, alpha: 1))
    c.saveGState()
    let k: CGFloat = 4.6
    c.translateBy(x: 128 - 23 * k + 16, y: 128 - 15 * k - 6)   // +16: the compact mascot sits left of its 46 pt box
    c.scaleBy(x: k, y: k)
    Renderer.draw(c, bounds: CGRect(x: 0, y: 0, width: 46, height: 30), scene: Scene(mood: .idle, t: 0.4, title: "", subtitle: ""), compact: true)
    c.restoreGState()
}

let promptPage: (CGContext) -> Void = { c in
    var x: CGFloat = pageW - 4
    var widths: [CGFloat] = []
    for t in ["No", "Always", "Yes"] {
        let a = NSAttributedString(string: t, attributes: [.font: NSFont.systemFont(ofSize: 13, weight: .semibold)])
        widths.append(a.size().width + 26)
    }
    x -= widths.reduce(0, +) + 12
    let start = x
    x += button(c, "Yes", x: x, color: CGColor(srgbRed: 0.20, green: 0.60, blue: 0.30, alpha: 1)) + 6
    x += button(c, "Always", x: x, color: CGColor(srgbRed: 0.22, green: 0.45, blue: 0.75, alpha: 1)) + 6
    _ = button(c, "No", x: x, color: CGColor(gray: 0.36, alpha: 1))
    Renderer.draw(c, bounds: CGRect(x: 0, y: 0, width: start - 8, height: 30),
                  scene: Scene(mood: .waiting, t: 0.6, title: "Needs you", subtitle: "Claude needs you · auth"), compact: false)
}

png(Int(W), Int(H), "cover.png") { c in
    c.setFillColor(bg); c.fill(CGRect(x: 0, y: 0, width: W, height: H))
    text("Touchbar Claude for Orca", 92, .bold, 1, y: 200)
    text("Every Orca agent on your Touch Bar and in Orca's status bar", 38, .medium, 0.62, y: 330)
    text("Jump to the agent that needs you · answer its prompt · send slash commands", 30, .regular, 0.42, y: 390)
    touchBar(c, y: 590, selected: 0, page: promptPage)
}

// MARK: Screenshots (1600 × 1000)

func shot(_ name: String, _ title: String, _ sub: String, selected: Int, page: @escaping (CGContext) -> Void) {
    png(Int(W), Int(H), name) { c in
        c.setFillColor(bg); c.fill(CGRect(x: 0, y: 0, width: W, height: H))
        headline(title, sub)
        touchBar(c, y: 520, selected: selected, page: page)
        text("Touchbar Claude for Orca", 24, .semibold, 0.35, y: 900)
    }
}

shot("shot-prompt.png", "Answer permission prompts", "Yes, Always or No from the Touch Bar, typed only while that prompt is on screen",
     selected: 0, page: promptPage)

Renderer.workingTitleWidth = NSAttributedString(string: "Wrangling...", attributes: [.font: NSFont.systemFont(ofSize: 14, weight: .semibold)]).size().width
// How to get both parts, as a picture: Orca's plugin page shows the screenshots, not the README.
png(Int(W), Int(H), "shot-install.png") { c in
    c.setFillColor(bg); c.fill(CGRect(x: 0, y: 0, width: W, height: H))
    text("Two parts, two installs", 64, .bold, 1, y: 92)
    text("The plugin runs in Orca. The mascot is the Touchbar Claude app on your Mac.", 30, .medium, 0.6, y: 190)
    let mono = NSFont.monospacedSystemFont(ofSize: 25, weight: .regular)
    func step(_ n: String, _ title: String, _ lines: [String], _ hint: String, y: CGFloat) {
        let x: CGFloat = 150
        c.setFillColor(CGColor(srgbRed: 0.85, green: 0.47, blue: 0.34, alpha: 1))
        c.fillEllipse(in: CGRect(x: x, y: y + 4, width: 40, height: 40))
        let num = NSAttributedString(string: n, attributes: [.font: NSFont.systemFont(ofSize: 24, weight: .bold), .foregroundColor: NSColor(white: 0.12, alpha: 1)])
        num.draw(at: NSPoint(x: x + 20 - num.size().width / 2, y: y + 24 - num.size().height / 2))
        text(title, 34, .semibold, 1, y: y + 4, x: x + 58)
        let box = CGRect(x: x, y: y + 66, width: W - 2 * x, height: CGFloat(lines.count) * 38 + 40)
        rounded(c, box, 16, fill: CGColor(srgbRed: 0.059, green: 0.059, blue: 0.067, alpha: 1), stroke: line)
        for (i, l) in lines.enumerated() {
            NSAttributedString(string: l, attributes: [.font: mono, .foregroundColor: NSColor(white: 0.96, alpha: 1)])
                .draw(at: NSPoint(x: box.minX + 28, y: box.minY + 20 + CGFloat(i) * 38))
        }
        text(hint, 24, .regular, 0.55, y: box.maxY + 16, x: x)
    }
    step("1", "The plugin, in Orca", ["orca plugin install keltuo/touchbar-claude-orca"],
         "Or Orca → Settings → Plugins → Touchbar Claude → Install", y: 280)
    step("2", "The mascot, on your Touch Bar", ["git clone -b orca-support https://github.com/keltuo/touchbar-claude.git",
                                               "cd touchbar-claude && ./install.sh --login"],
         "MacBook Pro with a Touch Bar · github.com/keltuo/touchbar-claude, branch orca-support", y: 560)
}

shot("shot-agents.png", "Every agent, one tap away", "The agents page: one button per agent, coloured by state. Tap one to switch to it",
     selected: 1) { c in
    let entries = [
        AgentEntry(id: "1", title: "fix-login", detail: "Claude", state: "waiting", terminalId: "t1"),
        AgentEntry(id: "2", title: "api", detail: "Codex", state: "working", terminalId: "t2"),
        AgentEntry(id: "3", title: "docs", detail: "Claude", state: "done", terminalId: "t3"),
        AgentEntry(id: "4", title: "website", detail: "Claude", state: "idle", terminalId: "t4"),
    ]
    drawItems(c, entries.map { e in
        let w = ceil(AgentItemView.width(of: e))
        let v = AgentItemView(frame: NSRect(x: 0, y: 0, width: w, height: 30)); v.entry = e
        return (v, w)
    })
}

shot("shot-commands.png", "Slash commands, typed by Orca", "Into the Claude agent of the workspace you're looking at, with no Accessibility permission",
     selected: 2) { c in
    let cmds = [SlashCommand(name: "compact", kind: .builtin), SlashCommand(name: "context", kind: .builtin),
                SlashCommand(name: "deploy", kind: .project), SlashCommand(name: "review-pr", kind: .user),
                SlashCommand(name: "model", kind: .builtin), SlashCommand(name: "simplify", kind: .builtin)]
    drawItems(c, cmds.map { cmd in
        let w = ceil(CommandItemView.width(of: cmd))
        let v = CommandItemView(frame: NSRect(x: 0, y: 0, width: w, height: 30)); v.command = cmd
        return (v, w)
    })
}

// The real Orca status bar (orca plugin shot --status-bar), its right end only.
if let path = statusBarShot, let img = NSImage(contentsOfFile: path),
   let cg = img.cgImage(forProposedRect: nil, context: nil, hints: nil) {
    let cropW = min(CGFloat(cg.width), 440)
    let crop = cg.cropping(to: CGRect(x: CGFloat(cg.width) - cropW, y: 0, width: cropW, height: CGFloat(cg.height)))!
    png(Int(W), Int(H), "shot-statusbar.png") { c in
        c.setFillColor(bg); c.fill(CGRect(x: 0, y: 0, width: W, height: H))
        headline("In Orca's status bar, too", "Any Orca, with or without a Touch Bar. Click it to jump to the agent that needs you")
        let k: CGFloat = 2.6
        let r = CGRect(x: (W - cropW * k) / 2, y: 520, width: cropW * k, height: CGFloat(cg.height) * k)
        rounded(c, r.insetBy(dx: -40, dy: -40), 28, fill: panel, stroke: line)
        c.saveGState()
        c.interpolationQuality = .high
        // CGContext.draw puts the image upright in y-up space; undo our flip for it.
        c.translateBy(x: 0, y: r.maxY); c.scaleBy(x: 1, y: -1)
        c.draw(crop, in: CGRect(x: r.minX, y: 0, width: r.width, height: r.height))
        c.restoreGState()
        text("Touchbar Claude for Orca", 24, .semibold, 0.35, y: 900)
    }
}

// MARK: Bare Touch Bar strips for the website (docs/index.html), like the app's own site

func strip(_ name: String, selected: Int, page: @escaping (CGContext) -> Void) {
    let contentW = (pageW + gap + navW) * s
    png(Int(contentW + 32), Int(30 * s + 24), name) { c in
        c.setFillColor(CGColor(gray: 0, alpha: 1)); c.fill(CGRect(x: 0, y: 0, width: contentW + 32, height: 30 * s + 24))
        c.saveGState()
        c.translateBy(x: 16, y: 12); c.scaleBy(x: s, y: s)
        page(c)
        c.translateBy(x: pageW + gap, y: 0)
        nav(c, selected: selected)
        c.restoreGState()
    }
}

strip("strip-prompt.png", selected: 0, page: promptPage)
strip("strip-working.png", selected: 0) { c in
    Renderer.draw(c, bounds: CGRect(x: 0, y: 0, width: pageW, height: 30),
                  scene: Scene(mood: .working, t: 0.9, title: "Wrangling...", subtitle: "Running a command · 1m 5s · 3 sessions"), compact: false)
}
strip("strip-agents.png", selected: 1) { c in
    let entries = [
        AgentEntry(id: "1", title: "fix-login", detail: "Claude", state: "waiting", terminalId: "t1"),
        AgentEntry(id: "2", title: "api", detail: "Codex", state: "working", terminalId: "t2"),
        AgentEntry(id: "3", title: "docs", detail: "Claude", state: "done", terminalId: "t3"),
        AgentEntry(id: "4", title: "website", detail: "Claude", state: "idle", terminalId: "t4"),
    ]
    drawItems(c, entries.map { e in
        let w = ceil(AgentItemView.width(of: e))
        let v = AgentItemView(frame: NSRect(x: 0, y: 0, width: w, height: 30)); v.entry = e
        return (v, w)
    })
}
strip("strip-commands.png", selected: 2) { c in
    let cmds = [SlashCommand(name: "compact", kind: .builtin), SlashCommand(name: "context", kind: .builtin),
                SlashCommand(name: "deploy", kind: .project), SlashCommand(name: "review-pr", kind: .user),
                SlashCommand(name: "model", kind: .builtin), SlashCommand(name: "simplify", kind: .builtin)]
    drawItems(c, cmds.map { cmd in
        let w = ceil(CommandItemView.width(of: cmd))
        let v = CommandItemView(frame: NSRect(x: 0, y: 0, width: w, height: 30)); v.command = cmd
        return (v, w)
    })
}
for (name, mood, title, sub) in [("strip-ready.png", Mood.idle, "Ready", "Waiting for your prompt"),
                                 ("strip-done.png", Mood.done, "Done!", "Finished in 3m 12s")] {
    strip(name, selected: 0) { c in
        Renderer.draw(c, bounds: CGRect(x: 0, y: 0, width: pageW, height: 30),
                      scene: Scene(mood: mood, t: mood == .done ? 1.2 : 0.4, title: title, subtitle: sub), compact: false)
    }
}

// The status bar crop on its own, for the website.
if let path = statusBarShot, let img = NSImage(contentsOfFile: path),
   let cg = img.cgImage(forProposedRect: nil, context: nil, hints: nil) {
    let cropW = min(CGFloat(cg.width), 440)
    let crop = cg.cropping(to: CGRect(x: CGFloat(cg.width) - cropW, y: 0, width: cropW, height: CGFloat(cg.height)))!
    let k: CGFloat = 2.5
    let w = Int(cropW * k), h = Int(CGFloat(cg.height) * k)
    png(w, h, "strip-statusbar.png") { c in
        c.interpolationQuality = .high
        c.translateBy(x: 0, y: CGFloat(h)); c.scaleBy(x: 1, y: -1)   // CGContext.draw wants y up
        c.draw(crop, in: CGRect(x: 0, y: 0, width: CGFloat(w), height: CGFloat(h)))
    }
}


// MARK: The Stats page: Claude and Codex plan usage (sample numbers)

let statsPage: (CGContext) -> Void = { c in
    let now = Date().timeIntervalSince1970
    Renderer.draw(c, bounds: CGRect(x: 0, y: 0, width: 46, height: 30), scene: Scene(mood: .idle, t: 0.4, title: "", subtitle: ""), compact: true)
    var u = AccountUsage(at: Date()); u.fiveHour = 38; u.fiveReset = now + 2 * 3600 + 10 * 60; u.week = 22; u.weekReset = now + 4 * 86400 + 3 * 3600
    var cx = CodexUsage(at: Date()); cx.fiveHour = 4; cx.fiveReset = now + 3600 + 31 * 60; cx.week = 6; cx.weekReset = now + 32 * 3600
    var d = SessionDetails(); d.contextTokens = 234_000; d.model = "claude-opus-5-5"
    var l = Limits(); l.contextLimit = 1_000_000
    var t = TodayStats.Totals(); t.tokens = 11_600_000; t.prompts = 14; t.sessions = 4
    StatsRenderer.draw(c, bounds: CGRect(x: 0, y: 0, width: pageW, height: 30), account: nil, usage: u, codex: cx,
                       details: d, limits: l, today: t)
}
shot("shot-stats.png", "Plan usage at a glance", "Claude and Codex, 5 hours and week, with reset times: the numbers Orca's status bar shows",
     selected: 3, page: statsPage)
strip("strip-stats.png", selected: 3, page: statsPage)
