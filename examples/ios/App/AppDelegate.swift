import AgentBridge
import SwiftUI
import UIKit

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let counter = CounterViewController()
        let tabs = UITabBarController()
        tabs.viewControllers = [
            tab(counter, "Counter", "plus.circle"),
            tab(FormViewController(), "Form", "square.and.pencil"),
            tab(ListViewController(), "List", "list.bullet"),
            tab(PagesViewController(), "Pages", "book"),
            tab(UIHostingController(rootView: SwiftUIScreen()), "SwiftUI", "swift"),
        ]
        let window = UIWindow(windowScene: scene)
        window.rootViewController = tabs
        window.makeKeyAndVisible()
        self.window = window
        startBridge(counter)
    }

    private func tab(_ root: UIViewController, _ title: String, _ icon: String) -> UIViewController {
        root.title = title
        let navigation = UINavigationController(rootViewController: root)
        navigation.tabBarItem = UITabBarItem(title: title, image: UIImage(systemName: icon), tag: 0)
        return navigation
    }

    private func startBridge(_ counter: CounterViewController) {
        AgentBridge.register("counter.set", description: "Set the counter: [number].") { args in
            guard let value = args.first?.intValue else { throw ToolError("counter.set takes a whole number") }
            counter.set(value)
            return ["count": JSON(value)]
        }
        AgentBridge.registerRestore("counter", pending: { counter.count == 0 ? nil : true }) {
            counter.set(0)
            return ["count": 0]
        }
        AgentBridge.start()
    }
}
