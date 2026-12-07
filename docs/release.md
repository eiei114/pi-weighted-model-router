# Release

This package uses npm Trusted Publishing with GitHub Actions OIDC.

Do not add `NPM_TOKEN` or long-lived npm tokens to GitHub Secrets.

## One-time npm setup

On npmjs.com, configure Trusted Publishing for this package:

- Publisher: GitHub Actions
- Repository: `eiei114/pi-weighted-model-router`
- Workflow filename: `publish.yml`

## Publish

```bash
npm version patch
git push
```

Merging a version bump does not publish. After merge, a maintainer dispatches `.github/workflows/auto-release.yml` on `main`:

```bash
gh workflow run auto-release.yml --ref main
```

That `workflow_dispatch` trigger declares no `inputs`, so there is no checkbox to tick: choosing `main` is the whole dispatch. Before it tags anything the workflow checks that

- the run is a `workflow_dispatch` on `main` (`github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main'`), checked out with `fetch-depth: 0` so every existing tag is visible;
- the `package.json` version is a stable `MAJOR.MINOR.PATCH` semver; a malformed or prerelease version fails the run;
- no `v<version>` tag exists yet — bump `package.json` past the newest stable `v*.*.*` tag first, because a version whose tag already exists makes the run report it and skip instead of releasing.

When all three hold it creates the `v<version>` tag, creates the GitHub Release, then explicitly dispatches `.github/workflows/publish.yml` for that tag.

The `v*.*.*` tag also triggers `.github/workflows/publish.yml`, which runs CI and publishes to npm when tags are pushed manually. Publishing also runs when a GitHub Release is published, and can be run manually from GitHub Actions with `workflow_dispatch`.

The workflow skips `name@version` if that exact package version already exists on npm.

## Workflow guardrail

Do not ship a new version bump with only `package.json` changes. The repository must include the release workflow pair:

- `.github/workflows/auto-release.yml` creates `v<version>` tags and GitHub Releases from an explicit `workflow_dispatch` on `main`. It has no `push` trigger, so merges run CI only.
- `.github/workflows/publish.yml` publishes to npm through Trusted Publishing.

Important: tags or releases created by `GITHUB_TOKEN` do not reliably fan out into another workflow through normal `push.tags` or `release.published` triggers. `auto-release.yml` explicitly dispatches `publish.yml` after creating the tag/release.

## GitHub Actions requirements

- `permissions: id-token: write`
- `permissions: actions: write` on auto-release so it can dispatch `publish.yml`
- `auto-release.yml` must call `gh workflow run publish.yml --ref "$TAG" -f ref="$TAG"`
- GitHub-hosted runner
- Node.js 24 for Trusted Publishing
- No `NPM_TOKEN`
- `npm publish` from `publish.yml`

## First release checklist

- [ ] `package.json` name is final
- [ ] `repository.url` points to the real GitHub repository
- [ ] npm Trusted Publisher is configured
- [ ] `npm run check` passes
- [ ] `npm pack --dry-run` contains only intended files
- [ ] CHANGELOG.md has the release date
