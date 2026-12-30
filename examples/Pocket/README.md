# Pocket

A small native UIKit counter for testing a Agent Space handoff. It starts with one **Add one** button. The reset test should fail until the feature is built.

Ask a teammate's agent to add Reset with accessibility identifier `reset`, preserving Add. Run `bash check-ios.sh` to build with Xcode and verify the score after each interaction on a disposable iPhone 17 Simulator. The check calls the native buttons' touch handlers in process. It uses no Apple sign-in or real device.

The six expected values are 0 at launch, 1 and 2 after two adds, 0 after Reset, 0 after another Reset and 1 after Add. Keep the probe and build script intact.
