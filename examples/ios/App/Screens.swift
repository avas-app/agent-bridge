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
        stack([value, button("counter-add", "Add one") { [unowned self] in set(count + 1) }, double], in: self)
    }
}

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
        stack([name, email, button("form-submit", "Submit") { [unowned self] in submit() }, result], in: self)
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

struct SwiftUIScreen: View {
    var body: some View {
        Text("SwiftUI")
    }
}
