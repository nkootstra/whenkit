# Whenkit Calendar access

Use the signed Whenkit.app as the only EventKit reader. Launch it through macOS Launch Services. Running the executable inside the app directly can attribute Calendar access to the terminal host.

For normal releases, use the [Release workflow](npm-release.md). These instructions cover local verification.

## Development and signing

Run `npm run check` on macOS to test the Swift package without signing or granting Calendar access. The steps below are for maintainers who build the official companion.

## Build and check

Use an Apple Silicon Mac with macOS 14 or later, Node 24, Xcode with Swift 6, and a Developer ID Application certificate. The CLI checks the app identifier `nl.nkootstra.whenkit` and Apple team `WQ8V5KRNUG`. Use a certificate from that team.

```sh
npm ci --ignore-scripts
npm test
security find-identity -v -p codesigning
WHENKIT_SIGN_IDENTITY="<certificate fingerprint>" npm run package:mac
```

The build requests a timestamp from Apple. The package check installs the archive in a temporary directory with install scripts disabled. It prints the install path. The app has a hardened runtime and the Calendar entitlement. The 0.0.1 preview has not been notarized.

## Notarize and test the release archive

After signing, submit the app to Apple. Use a Keychain profile configured with `xcrun notarytool store-credentials` for the signing team. Run these commands from the repository root.

```sh
app=apps/cli/dist/Whenkit.app
ditto -c -k --keepParent "$app" apps/cli/dist/Whenkit.zip
xcrun notarytool submit apps/cli/dist/Whenkit.zip --keychain-profile "<profile>" --wait
```

Continue only when Apple reports `Accepted`. Staple the ticket before packing. Repeat notarization if you rebuild or sign the app again.

```sh
xcrun stapler staple "$app"
xcrun stapler validate "$app"
spctl --assess --type execute --verbose=4 "$app"
npm run test:package
```

Use the directory from `Verified installation at` to check the copy installed by npm.

```sh
prefix="<installation directory>"
installed="$prefix/lib/node_modules/whenkit/dist/Whenkit.app"
codesign --verify --strict "$installed"
xcrun stapler validate "$installed"
spctl --assess --type execute --verbose=4 "$installed"
```

Gatekeeper must report `accepted` and `source=Notarized Developer ID`. Publish only the tested archive from that directory.

## Local checks

- Run `node apps/cli/dist/cli.js doctor` to check the platform, signature, companion protocol and Calendar access. This command never requests permission.
- Run `node apps/cli/dist/cli.js auth` in an interactive terminal. Continue only if the macOS prompt names Whenkit. Reading requires full access. The companion contains no event mutation operations.
- Run `node apps/cli/dist/cli.js probe` and select two different calendars. Compare the two counts with tomorrow in Calendar, in selection order. The probe counts local EventKit occurrences from midnight to the next midnight in the Mac's time zone. It does not evaluate availability.
- Turn off Whenkit in System Settings → Privacy & Security → Calendars. Run the probe again. Expect exit code 3 and no counts.

Exit code 0 means success. Code 2 means invalid usage. Code 3 means access is missing or the owner cancelled. Code 4 means the result is unavailable or incomplete.

## Verify calendar access before release

Use a dedicated test calendar. Keep personal calendars and agent credentials out of test logs. Run the installed CLI from the temporary directory printed by the package check.

1. Run `whenkit doctor` before and after an in-place upgrade. Check that the signed app retains the existing permission.
2. Create two temporary events for tomorrow in Calendar. Schedule them from 09:00 to 09:45 and from 09:30 to 10:15. Add a location and a sample meeting link to one event.
3. Run `whenkit setup`. Select only the test calendar. Confirm that Details shows the location and meeting link. Change access to Travel and verify that the location remains and the meeting link disappears.
4. Choose Busy. Check that the events form one busy interval. Run `whenkit free --tomorrow --duration 30m --between 09:00-12:00`. The available interval should run from 10:15 to 12:00.
5. Set the last calendar to Off. Decline removal and verify that access remains. Repeat and confirm removal. The next personal read must fail. The connection must remain available.
6. Delete the temporary events and verify their removal in Calendar. Restore the original Whenkit permission in System Settings if you changed it.
