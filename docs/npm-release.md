# Release Whenkit with npm

Publishing the source on GitHub does not publish a package to npm. The Check workflow runs tests without signing credentials or npm publish access. Only the release maintainer should stage and approve an npm release.

## Release from the signing Mac

Only the `whenkit` workspace is published. The CLI bundles the internal packages and includes a separate subscription worker. Keep `"private": true` in the root package manifest to prevent accidental publication.

1. Choose an unused version. Update the CLI version, companion version and build number. Review the npm README and release contents.
2. [Sign the app, obtain Apple notarization and staple the ticket](macos-permissions.md#notarize-and-test-the-release-archive). Inspect `npm pack --workspace=whenkit --dry-run`.
3. Test the exact archive from `npm run test:package`. Verify the installed signature, stapled ticket and Gatekeeper assessment. Compare counts against Calendar.
4. Sign in with `npm login` and check `npm whoami`. From the temporary install directory, use `npm stage publish ./whenkit-<version>.tgz --access public` for the reviewed archive. Check `npm stage list whenkit` and `npm stage view <stage-id>`.
5. When ready, run `npm stage approve <stage-id>` and complete the npm challenge. Verify the registry version and compare the downloaded archive with the tested copy.

## Later GitHub releases

Local releases can continue without any GitHub credentials. For automation, use a GitHub-hosted runner with `contents: read` and `id-token: write`. Prepare a reviewed `.github/workflows/release.yml` that stages the signed archive. Apple signing and notarization require separate arrangements. npm OIDC covers only npm authentication.

After the release workflow is reviewed and merged, run the following command and verify the trust configuration.

```sh
npm trust github whenkit --repo nkootstra/whenkit --file release.yml --allow-stage-publish
npm trust list whenkit
```

Complete the first trusted publish within two days. The stage-only grant keeps final approval with a maintainer. For a public package built from a public repository, npm trusted publishing can attach provenance automatically.

See [staged publishing](https://docs.npmjs.com/staged-publishing/), [npm trust](https://docs.npmjs.com/cli/v11/commands/npm-trust/) and [trusted publishing](https://docs.npmjs.com/trusted-publishers/).
