# Whenkit Calendar access

Use the signed Whenkit.app as the only EventKit reader. Launch it through macOS Launch Services. Running the executable inside the app directly can attribute Calendar access to the terminal host.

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

## Evidence from 21 December 2026

| Check | Result on macOS 27.0.1, Apple Silicon |
| --- | --- |
| Standalone experiment | macOS attributed the helper launched here to Orca. It retained access after Whenkit lost access. Excluded from the package. |
| Signed experiment with identifier ending in .probe | Whenkit had its own Calendar switch. Two signed builds at separate paths retained access. Both denied reads after revocation. |
| Independent comparison | A temporary signed experiment selected two calendars by unique name because the picker could not be automated. Its counts of 1 and 0 matched Calendar for 22 December. |
| Project app with a new identifier | Verified the installed signature and protocol. Doctor reported notDetermined. The interactive probe exited with code 3 without requesting access. Removing the app caused doctor to exit with code 4. |

## Project preview checks

On the same Mac, the owner granted access to the project app. The installed CLI reported fullAccess ten times in succession. A fast exit previously caused open -W to return status 1 even when the app wrote a complete reply. The CLI now checks that reply and rejects missing or invalid data.

Computer Use could not reach the installed calendar picker. A temporary signed build with the same project identifier supplied the two selections in place of the picker. The preview CLI and EventKit read path returned [1,0] for 22 December. This matched the Calendar week view. The temporary build was deleted and its selection code is absent from the archive.

## Remaining checks

Verify the installed picker against Calendar. Check permission after a reboot. Repeat on the Mac mini without Xcode. Test revocation during a read when the long-lived reader is available.

After the test, I reset Calendar permission for nl.nkootstra.whenkit with tccutil. The installed doctor and probe commands both reported notDetermined. The probe returned exit code 3 without calendar data.

## Local beta verification

On 21 December 2026 the signed local 0.1.0 build ran on Apple Silicon with macOS 27.0.1. The Mac already had Calendar access enabled for the project app. All setup credentials and grants used a temporary home directory.

The test used two temporary events in one dedicated iCloud calendar. The events ran from 09:00 to 09:45 and from 09:30 to 10:15 on 22 December, in Europe/Amsterdam. Each event had a different station as its text location. The signed reader had no write operations. A separate local fixture created and removed those events.

The CLI, HTTP and MCP reported a gap from 10:15 to 12:00 for a 30-minute request. Only the travel profile received locations. Busy received one merged interval. The test also verified a grant downgrade, credential revocation, pause and resume. The HTTP listener bound only to 127.0.0.1. The installed package ran on Node 22.23.4 and Node 24.22.1. Coordinates were covered by synthetic tests.

## Upgrade and permission review

On 21 December 2026, the public 0.0.1 preview and the signed local 0.1.0 beta reported full Calendar access before and after an in-place upgrade in a temporary installation directory. The test used a separate home directory for the profile.

A temporary event in the dedicated iCloud calendar included a station and a Google Meet link. Details returned both. Travel kept the station and omitted the link. Declining removal kept the event readable. Confirming removal blocked the next personal read and left the Apple Calendar connection in place. The test removed the event and verified its absence in Calendar.
