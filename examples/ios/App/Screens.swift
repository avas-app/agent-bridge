import SwiftUI
import UIKit

private func stack(_ views: [UIView], in controller: UIViewController) {
    controller.view.backgroundColor = .systemBackground
    let stack = UIStackView(arrangedSubviews: views)
    stack.axis = .vertical
    stack.spacing = 16
    stack.translatesAutoresizingMaskIntoConstraints = false
    controller.view.addSubview(stack)
    let guide = controller.view.safeAreaLayoutGuide
    NSLayoutConstraint.activate([
        stack.topAnchor.constraint(equalTo: guide.topAnchor, constant: 24),
        stack.leadingAnchor.constraint(equalTo: guide.leadingAnchor, constant: 24),
        stack.trailingAnchor.constraint(equalTo: guide.trailingAnchor, constant: -24),
    ])
}

private func label(_ id: String, _ text: String = "") -> UILabel {
    let label = UILabel()
    label.accessibilityIdentifier = id
    label.text = text
    label.textAlignment = .center
    return label
}

private func button(_ id: String, _ title: String, _ action: @escaping () -> Void) -> UIButton {
    let button = UIButton(configuration: .filled(), primaryAction: UIAction(title: title) { _ in action() })
    button.accessibilityIdentifier = id
    return button
}

final class CounterViewController: UIViewController {
    private(set) var count = 0
    private let value = label("counter-value", "Count: 0")

    func set(_ count: Int) {
        self.count = count
        value.text = "Count: \(count)"
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        let double = UIButton(primaryAction: UIAction(title: "Double") { [unowned self] _ in set(count * 2) })
        double.accessibilityIdentifier = "counter-double"
        stack([value, button("counter-add", "Add one") { [unowned self] in set(count + 1) }, double, panPosition], in: self)
        panBox.backgroundColor = .systemTeal
        panBox.accessibilityIdentifier = "pan-box"
        panBox.frame = CGRect(x: 40, y: 320, width: 80, height: 80)
        panBox.addGestureRecognizer(UIPanGestureRecognizer(target: self, action: #selector(panned(_:))))
        view.addSubview(panBox)
        tapBox.backgroundColor = .systemPink
        tapBox.accessibilityIdentifier = "tap-box"
        tapBox.frame = CGRect(x: 200, y: 320, width: 80, height: 80)
        tapBox.addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(tapped)))
        view.addSubview(tapBox)
    }

    private let panBox = UIView()
    private let tapBox = UIView()
    private let panPosition = label("pan-position", "Pan: 0,0")
    private var panStart = CGPoint.zero

    @objc private func panned(_ pan: UIPanGestureRecognizer) {
        if pan.state == .began { panStart = panBox.center }
        let move = pan.translation(in: view)
        panBox.center = CGPoint(x: panStart.x + move.x, y: panStart.y + move.y)
        panPosition.text = "Pan: \(Int(move.x)),\(Int(move.y))"
    }

    @objc private func tapped() { set(count + 10) }
}

private struct Plant: Decodable { var name: String }

final class FormViewController: UIViewController, UITextFieldDelegate {
    private let name = UITextField()
    private let email = UITextField()
    private let result = label("form-result")

    override func viewDidLoad() {
        super.viewDidLoad()
        for (field, id, placeholder) in [(name, "form-name", "Name"), (email, "form-email", "Email")] {
            field.accessibilityIdentifier = id
            field.placeholder = placeholder
            field.borderStyle = .roundedRect
            field.autocapitalizationType = .none
            field.autocorrectionType = .no
            field.delegate = self
        }
        stack([
            name, email, button("form-submit", "Submit") { [unowned self] in submit() }, result,
            button("net-load", "Load plants") { [unowned self] in loadPlants() }, plants,
        ], in: self)
    }

    private let plants = label("net-result")

    private func loadPlants() {
        plants.text = "Loading"
        URLSession.shared.dataTask(with: URL(string: "https://plants.example.invalid/api/plants")!) { [weak self] data, _, error in
            var text = "Failed: \(error?.localizedDescription ?? "no data")"
            if let data, let list = try? JSONDecoder().decode([Plant].self, from: data) {
                text = "Plants: " + list.map(\.name).joined(separator: ", ")
            }
            DispatchQueue.main.async { self?.plants.text = text }
        }.resume()
    }

    private func submit() {
        view.endEditing(true)
        result.text = "Sent \(name.text ?? "") <\(email.text ?? "")>"
    }

    func textFieldShouldReturn(_ textField: UITextField) -> Bool {
        if textField === name { email.becomeFirstResponder() } else { submit() }
        return true
    }
}

final class ListViewController: UITableViewController {
    private var selected: Int?

    override func viewDidLoad() {
        super.viewDidLoad()
        tableView.accessibilityIdentifier = "list"
        tableView.register(UITableViewCell.self, forCellReuseIdentifier: "row")
    }

    override func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int { 200 }

    override func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
        let cell = tableView.dequeueReusableCell(withIdentifier: "row", for: indexPath)
        cell.accessibilityIdentifier = "row-\(indexPath.row)"
        var content = cell.defaultContentConfiguration()
        content.text = "Row \(indexPath.row)"
        cell.contentConfiguration = content
        cell.accessoryType = selected == indexPath.row ? .checkmark : .none
        return cell
    }

    override func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
        selected = indexPath.row
        navigationItem.title = "Row \(indexPath.row)"
        tableView.reloadData()
    }
}

final class PagesViewController: UIPageViewController, UIPageViewControllerDataSource, UIPageViewControllerDelegate {
    private let pages: [UIViewController] = (1...3).map { number in
        let page = UIViewController()
        page.view.backgroundColor = .systemBackground
        let text = label("page-\(number)", "Page \(number)")
        text.translatesAutoresizingMaskIntoConstraints = false
        page.view.addSubview(text)
        NSLayoutConstraint.activate([
            text.centerXAnchor.constraint(equalTo: page.view.centerXAnchor),
            text.centerYAnchor.constraint(equalTo: page.view.centerYAnchor),
        ])
        return page
    }

    init() { super.init(transitionStyle: .scroll, navigationOrientation: .horizontal) }
    required init?(coder: NSCoder) { fatalError() }

    override func viewDidLoad() {
        super.viewDidLoad()
        dataSource = self
        delegate = self
        view.accessibilityIdentifier = "pages"
        setViewControllers([pages[0]], direction: .forward, animated: false)
        navigationItem.title = "Page 1"
    }

    func pageViewController(_ controller: UIPageViewController, viewControllerBefore viewController: UIViewController) -> UIViewController? {
        pages.firstIndex(of: viewController).flatMap { $0 > 0 ? pages[$0 - 1] : nil }
    }

    func pageViewController(_ controller: UIPageViewController, viewControllerAfter viewController: UIViewController) -> UIViewController? {
        pages.firstIndex(of: viewController).flatMap { $0 + 1 < pages.count ? pages[$0 + 1] : nil }
    }

    func pageViewController(
        _ controller: UIPageViewController, didFinishAnimating finished: Bool,
        previousViewControllers: [UIViewController], transitionCompleted completed: Bool
    ) {
        if completed, let shown = viewControllers?.first, let index = pages.firstIndex(of: shown) {
            navigationItem.title = "Page \(index + 1)"
        }
    }
}

struct SwiftUIScreen: View {
    @State private var count = 0
    @State private var name = ""
    @State private var offset = CGSize.zero
    @State private var dragStart = CGSize.zero
    @State private var notifications = false

    var body: some View {
        VStack(spacing: 12) {
            HStack {
                Text("Taps: \(count)").accessibilityIdentifier("swiftui-count")
                Button("Add one") { count += 1 }.accessibilityIdentifier("swiftui-add")
                Button("Disabled") {}.disabled(true).accessibilityIdentifier("swiftui-disabled")
            }
            TextField("Name", text: $name)
                .textFieldStyle(.roundedBorder)
                .autocorrectionDisabled()
                .textInputAutocapitalization(.never)
                .accessibilityIdentifier("swiftui-name")
            Text(name.isEmpty ? "Nobody yet" : "Hello \(name)").accessibilityIdentifier("swiftui-greeting")
            Toggle("Notifications", isOn: $notifications).accessibilityIdentifier("swiftui-toggle")
            ZStack {
                RoundedRectangle(cornerRadius: 8).fill(Color.orange).frame(width: 70, height: 70)
                    .offset(offset)
                    .accessibilityElement()
                    .accessibilityLabel("Drag box")
                    .accessibilityIdentifier("swiftui-drag-box")
                    .gesture(
                        DragGesture()
                            .onChanged { offset = CGSize(width: dragStart.width + $0.translation.width, height: dragStart.height + $0.translation.height) }
                            .onEnded { _ in dragStart = offset })
            }
            .frame(height: 90)
            Text("Drag: \(Int(offset.width)),\(Int(offset.height))").accessibilityIdentifier("swiftui-drag-position")
            List(0..<100, id: \.self) { row in
                Text("Item \(row)").accessibilityIdentifier("swiftui-row-\(row)")
            }
            .listStyle(.plain)
            .accessibilityIdentifier("swiftui-list")
        }
        .padding()
    }
}
