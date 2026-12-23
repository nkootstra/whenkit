# Release Whenkit

## Publish a prepared version

1. Check the version in [apps/cli/package.json](../apps/cli/package.json) and the [release notes](../apps/cli/CHANGELOG.md). Wait for **Check** to pass on `main`.
2. Open [Actions → Release](https://github.com/nkootstra/whenkit/actions/workflows/release.yml). Select **Run workflow** and leave the branch at **main**.
3. Choose **publish** and press **Run workflow**. This publishes immediately after the checks pass. No separate npm approval follows.

Select **verify** to test the same build, Apple notarization and installation without publishing, tagging or creating a GitHub Release. Both modes send the signed app to Apple. Merging a PR alone never publishes anything.

## Prepare the next version

The first automated release already has a version and changelog entry. For subsequent releases, run `npm run changeset` in a feature branch. Select the public `whenkit` package, choose the version bump and describe the user-facing change. Commit the generated file with the change. Include bundled provider changes in the same package.

When ready to release, run `npm run version-packages` in a release preparation PR. Review and commit the changelog, package manifest, lockfile and removal of the consumed changesets. Merge that PR before using the button. The workflow accepts stable versions and rejects pending changesets. The CLI, MCP server and Swift app use the CLI package version. The native build number uses the commit count.

## MCP Registry

[server.json](../server.json) describes Whenkit for the [MCP Registry](https://modelcontextprotocol.io/registry/quickstart). `npm run version-packages` updates its version. After the npm release succeeds, publish the entry from the repository root. The registry checks `mcpName` in the published package, so versions before 0.2.0 cannot be listed.

```sh
mcp-publisher login github
mcp-publisher publish
```

## Verification and recovery

The hosted Mac runs the tests, signs the app in a temporary keychain, submits it to Apple and staples the ticket. The package check installs the archive with install scripts disabled, checks its version and signature, verifies Gatekeeper acceptance and runs the CLI. The workflow saves the archive, SHA-256 checksum and release notes as a run artifact.

The npm job checks that the commit is still at the tip of `main`, verifies the checksum and publishes the tested archive with provenance. It compares npm's SHA-512 integrity value with the local archive. Only then does GitHub create the version tag and release with the archive and checksum.

If publication or release creation fails, use **Re-run failed jobs** on the original run. This reuses the tested archive. A new build can have a different signing timestamp. If npm already has the version, a retry continues only if the archive matches. Stop and investigate any mismatch. Never replace a published tag to resolve one.

## Maintainer setup

Use two GitHub environments. Restrict each to the `main` branch. Limit write access to trusted maintainers. Changes to release scripts or workflows on `main` can affect signing and publication.

- **apple-signing** holds `DEVELOPER_ID_P12` (base64 of a password-protected Developer ID Application identity), `DEVELOPER_ID_PASSWORD`, `ASC_KEY_P8` (base64 of the App Store Connect team key), `ASC_KEY_ID` and `ASC_ISSUER_ID`. Update these secrets when rotating keys. See [macOS signing](macos-permissions.md) for local checks.
- **npm** is the environment name in the npm trusted publisher configuration. Only the publish job requests an OIDC token. No npm access token is stored in GitHub.

Connect npm once when ready for the first release. Use the package owner's authenticated npm CLI.

```sh
npm trust github whenkit --repo nkootstra/whenkit --file release.yml --env npm --allow-publish
npm trust list whenkit
```

Complete the first successful publish within two days of creating the trust relationship. If it expires, remove the expired configuration and create it again. See [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/) and [npm trust](https://docs.npmjs.com/cli/v11/commands/npm-trust/).
