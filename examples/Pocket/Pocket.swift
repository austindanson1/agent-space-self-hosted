import UIKit

@main
final class Pocket: UIResponder, UIApplicationDelegate {
  func application(_ app: UIApplication, configurationForConnecting session: UISceneSession,
                   options: UIScene.ConnectionOptions) -> UISceneConfiguration {
    let config = UISceneConfiguration(name: nil, sessionRole: session.role)
    config.delegateClass = PocketScene.self
    return config
  }
}

final class PocketScene: UIResponder, UIWindowSceneDelegate {
  var window: UIWindow?
  func scene(_ scene: UIScene, willConnectTo session: UISceneSession,
             options connectionOptions: UIScene.ConnectionOptions) {
    guard let scene = scene as? UIWindowScene else { return }
    let window = UIWindow(windowScene: scene)
    let counter = Counter()
    window.rootViewController = counter
    self.window = window
    window.makeKeyAndVisible()
    if CommandLine.arguments.contains("--verify-reset") {
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) {
        verifyCounter(counter.view)
      }
    }
  }
}

final class Counter: UIViewController {
  private var score = 0
  private let amount = UILabel()
  private let ice = UIColor(red: 0.64, green: 0.88, blue: 1, alpha: 1)

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = UIColor(white: 0.035, alpha: 1)
    let title = UILabel()
    title.text = "P O C K E T"
    title.font = .systemFont(ofSize: 13, weight: .bold)
    title.textColor = ice
    title.textAlignment = .center

    amount.accessibilityIdentifier = "score"
    amount.font = .monospacedDigitSystemFont(ofSize: 100, weight: .medium)
    amount.textColor = .white
    amount.textAlignment = .center
    amount.adjustsFontSizeToFitWidth = true
    amount.text = String(score)

    let add = UIButton(type: .system)
    add.accessibilityIdentifier = "add"
    add.configuration = .filled()
    add.configuration?.title = "Add one"
    add.configuration?.cornerStyle = .capsule
    add.configuration?.buttonSize = .large
    add.configuration?.baseBackgroundColor = ice
    add.configuration?.baseForegroundColor = .black
    add.addAction(UIAction { [weak self] _ in
      guard let self else { return }
      score += 1
      amount.text = String(score)
    }, for: .touchUpInside)

    let column = UIStackView(arrangedSubviews: [title, amount, add])
    column.axis = .vertical
    column.spacing = 24
    column.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(column)
    NSLayoutConstraint.activate([
      column.centerXAnchor.constraint(equalTo: view.safeAreaLayoutGuide.centerXAnchor),
      column.centerYAnchor.constraint(equalTo: view.safeAreaLayoutGuide.centerYAnchor),
      column.widthAnchor.constraint(equalTo: view.safeAreaLayoutGuide.widthAnchor, multiplier: 0.72),
    ])
  }
}
