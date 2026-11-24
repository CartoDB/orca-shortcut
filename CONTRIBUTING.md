# Contributing

Issues and pull requests are welcome.

## Before you open an issue

- Never paste your Shortcut API token, story contents you can't share, or `orca plugin logs` output without reading it first.
- Include your Orca version (`orca --version`), your OS, and what you expected to happen.
- Report security problems privately: see [SECURITY.md](SECURITY.md).

## Working on the plugin

Needs Orca 1.4.259 or later and Node 20.6 or later (`.nvmrc` pins the version CI uses). There is no build step; Orca transpiles the TypeScript when it loads.

```sh
npm ci --ignore-scripts            # TypeScript, Node types and Prettier, for checks only
orca plugin types .                # Orca's typings, which the type check needs
orca plugin dev watch . --check    # load your checkout into Orca and reload on save
orca plugin test .                 # unit tests for the API client, worker and panel
orca plugin check .                # renders the panel scenarios in src/panel.check.ts
npm run typecheck                  # the panel is checked without Node's types, as it runs without Node
npm run format                     # or format:check
```

The plugin has no runtime dependencies; `package.json` only holds these tools.

- `src/worker.ts` handles the panel's requests and talks to Orca's host API.
- `src/shortcut.ts` is the Shortcut API client.
- `src/panel.tsx` is the sidebar panel.
- `src/orca-cli.ts` wraps the `orca` CLI for the three things the host API doesn't offer.

The panels in the screenshots come from the made-up stories in `src/panel.check.ts`, never from a real Shortcut workspace; the framing and captions around them are added afterwards:

```sh
orca plugin shot . --scenario shot-story --theme dark --width 420 --height 1200
```

## Pull requests

- Keep a PR to one change, with tests for the behaviour it adds or fixes.
- CI runs the formatting check, the type check, `orca plugin validate`, `test` and `check` against the oldest Orca the plugin supports and the newest release. Run them locally first.
- Prefer Orca's host API over the `orca` CLI. A new CLI call needs a reason the host API can't cover it.
- PR titles and commit messages follow [Conventional Commits](https://www.conventionalcommits.org/) (the Commitizen style): `type(scope): subject`, for example `fix(panel): keep the story open while a comment is unsaved`. Types: `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, `revert`; the scope is optional and the subject starts lowercase. CI checks the PR title.
- PRs are squash-merged into `main` with the PR title as the commit title, and need a code owner's approval.

## Releases

Releases come from the commit titles on `main`, through [release-please](https://github.com/googleapis/release-please):

1. Every merge to `main` updates one open **release PR** that bumps `version` in `orca-plugin.json` and `package.json` and adds the changes to `CHANGELOG.md`. `fix` makes a patch release and `feat` a minor one; before 1.0.0 a breaking change (`feat!:` or a `BREAKING CHANGE:` footer) is a minor release too. `perf`, `revert` and `docs` make a patch release; other types stay out of the changelog and don't release on their own.
2. Merging the release PR tags `vX.Y.Z` and publishes a GitHub release with those notes.
3. Orca's community catalog lists the new tag within about an hour, and Orca installs it for users 12 hours after it's listed, unless the release adds a capability, command, panel or event, which each user approves first.

The release PR is opened by GitHub Actions, so CI doesn't run on it; it runs on `main` once the PR merges, checking that the manifest and `package.json` agree on the version and that `orca plugin release-entry .` accepts the release. Release tags can't be moved or deleted.
