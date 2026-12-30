# Project Mac

Ask for a feature in your regular Codex chat. Your teammate’s Codex chooses the commands, edits the project and runs the tests on **their** Mac. It can build an iOS app with Xcode, launch it in Simulator, inspect a failure, fix the issue and test again. You get the result and a branch name. A shared diff is optional.

> Ask Maya’s agent to add Reset to Pocket. Keep Add working, test all six counter states on iPhone Simulator and tell me the branch.

Only the **receiving** developer needs a Project Mac. You can send this request without Xcode or Tart. Both companions must be running to complete a handoff.

## Authorize once

1. Set up a clean template below. Connect the Git checkout under **Projects**. Use a separate sign-in profile for incoming Codex work if prompted. That profile stays on the host.
2. Open the confirmed friend → **Full access**. Choose **Project Mac** beside the project. Allow **Unlimited runs** if this person can use your remaining Codex allowance. Check **Send the code diff** if they can see source changes and context.
3. Confirm. Matching private builds can now proceed without individual file, command, simulator, save or routine reply prompts. A request for a different project, a group or a reply flagged for review can still need you. Other waiting requests keep their existing status.
4. **Turn off** stops that grant. **Pause** stops all incoming work. You can inspect commands, checks and changes in the conversation. A turn already dispatched can still use your plan.

A friend can influence **everything inside the guest**. Keep the entire template and every allowed project safe for that person to see. No automated filter catches all sensitive information. Use a separate project template for dependencies or data that other teammates may not access.

## Prepare a template

Use an Apple silicon Mac with current Xcode command line tools, hardware virtualization, fast APFS storage and the signed [Tart distribution](https://tart.run/quick-start/). Follow Apple’s and your organization’s terms for your own macOS guest and SDKs. No OS, Xcode, runtime, credentials or VM image is included. The pilot used Tart 2.43.0, a clean macOS Tahoe guest with the Tart guest agent, six virtual CPUs, 8 GiB RAM, Xcode 27 and the iOS 26.2 runtime. Reserve space for the template, working clone, build products and swap. The test template alone used about 56 GB.

1. Install macOS in a new, dedicated local Tart guest. Keep iCloud, browsers, developer accounts, email, Keychain contents, signing identities, production databases and Codex sign-in out of it. Never clone your daily Mac. Do not supply personal directories or device access. Prepare only redistributable or appropriately licensed inputs.
2. Inside the guest, complete Xcode setup and [install an iOS simulator runtime](https://developer.apple.com/documentation/xcode/downloading-and-installing-additional-xcode-components). Accept the applicable terms personally. Confirm that the usual local user can run `xcodebuild -version`, `xcodebuild -checkFirstLaunchStatus` and `xcrun simctl list runtimes` through `tart exec`. The agent must start on boot.
3. Prepare trusted dependencies, SDKs and fixture data before accepting any requests. A guest has no network during the task. A project can include a documented offline bootstrap that copies its prepared dependencies from a clean location such as `$HOME/BuildInputs`. Leave `$HOME/FriendsProject` absent so Agent Space can create it. Only the filtered Git snapshot is supplied by Agent Space. Update the template when dependencies change.
4. Warm a signed-out phone once **inside this clean guest**. This avoids paying for iOS migration on each request. Pocket recognizes this optional marker. Pick an available model supported by your runtime.

```sh
set -eu
device=$(xcrun simctl create "Agent Space Clean iPhone" "iPhone 17")
xcrun simctl bootstatus "$device" -b
xcrun simctl shutdown "$device"
printf '%s\n' "$device" > "$HOME/.friends-clean-iphone"
```

5. Shut down the template. On the host, confirm it appears as stopped under `tart list --source local`. Set the three paths below for the Git root, Tart storage directory containing `vms` and signed Tart executable. Use the same Agent Space profile as the receiving companion.

```sh
project="/absolute/path/to/your/project"
template="friends-xcode"
storage="${TART_HOME:-$HOME/.tart}"
tart="$(command -v tart)"
app="$HOME/Applications/Agent Space.app/Contents/Resources"
"$app/node" "$app/cli.cjs" project-mac "$project" "$template" "$storage" "$tart"
```

In a portable macOS checkout, run `node dist/cli.cjs project-mac "$project" "$template" "$storage" "$tart"` instead. Linking checks the template and executable and writes a local binding. It grants nobody access. Refresh Agent Space and look for **Project Mac ready** under **Projects**.

To replace a template, turn off the relevant grant, update and stop the template, repeat the link command and reauthorize the friend. The companion pins the selected paths and file identities, sizes and modification times. This detects ordinary replacement or changes, with no guarantee against a hostile local administrator. Relinking rotates the binding even when the paths match. To detach it, use `"$app/node" "$app/cli.cjs" unlink-mac "$project"`. The template remains yours.

## Try the sample first

Copy the supplied `examples/Pocket` folder outside the source checkout. Initialize a local Git repository on a named branch, add the five sample files and commit. Connect this new root as **Pocket**. There is no need to publish it. Its original test fails on the missing Reset button. The completed version should build and pass six native score checks using `bash check-ios.sh`. These are in-process UIKit button actions in a running Simulator. They do not verify touch geometry, accessibility, pixel layout or a physical device.

## Where work runs

- The owner’s Codex uses an ephemeral thread with three client tools. The sender has no shell or direct connection to either computer. Individual commands go to a fresh offline clone over Tart’s guest-agent channel. They start in `$HOME/FriendsProject` under zsh with error and pipeline checking. Each call starts a new shell. A fresh local Git baseline supports status and diff without access to the owner’s Git history, author details or remotes. Files persist across calls in that one request.
- The VM gets no mounted host folder, clipboard, secrets from the owner’s environment, developer sign-in or routable network. The input snapshot has limits of 30,000 paths, 96 MiB of text and 1 GiB in total. It excludes hidden files, Git history, local changes, symlinks, sensitive-looking files and unsupported formats. Native project definitions and selected asset catalogs are build inputs. Consumers must prepare other inputs in the guest.
- The Codex provider still receives the request, selected source, bounded command output and tool results. The receiving model can inspect a screenshot of a running simulator in this guest. Agent Space passes only an inline PNG to the receiving turn. It does not save the image in command history or attach it to the reply. The owner’s local history records command text, durations and exit codes. The requester sees the released answer, branch and check status plus any authorized patch. Never put secrets into commands or project files.
- The agent selects eligible source files for the draft. A new capture invalidates earlier checks. It must keep the final files and run the final check afterwards. Agent Space compares the captured bytes again before saving. A green check means the chosen command exited successfully in the guest. It does not prove that tests were complete, unchanged or run against a clean branch. Rebuild independently before merging.
- Changes are saved on a local branch. The checkout, index, production services and remotes are left alone. Only approved source changes survive the VM. Protected build settings and automation stay outside the saved diff. Changes spanning more than 80 files or 2 MiB need a smaller assignment.
- The normal task deadline applies on capped grants. Unlimited Project Mac requests have a one-hour deadline. The owner can cancel at any time. Time limits and free-space checks reduce resource pressure. They cannot guarantee memory or disk availability. Work stops when the machine, project or permission no longer matches.

## Troubleshooting

**No Project Mac option.** Check the app profile, executable signature, exact Git root and connected base branch. Confirm the template is local and stopped. If you moved the checkout, replaced the template or updated Tart, relink and review access. Projects can still use their other independently approved modes.

**A build needs credentials or downloads.** Provide a prebuilt dependency cache, test doubles or synthetic data inside a new clean template. Never add a private account to satisfy a build. State what could run and what remains unverified.

**An interruption left a clone.** Quit the owned companion when idle. List VMs in the exact storage root with `TART_HOME="$storage" "$tart" list --source local`. Agent Space names a task clone `friends-` followed by 24 random hexadecimal characters. Verify its ownership, stopped state and lack of other users before deleting only that VM through Tart. Do not bulk-delete by prefix. Normal completion, cancellation and revocation remove the task clone automatically. Preserve the template.
