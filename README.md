# Shortcut for Orca

An [Orca](https://www.onorca.dev) plugin that brings [Shortcut](https://shortcut.com) stories into Orca's sidebar and ties them to workspaces and agents.

Orca integrates Linear and Jira natively. Native Shortcut support is proposed in [stablyai/orca#16248](https://github.com/stablyai/orca/issues/16248) and [stablyai/orca#16249](https://github.com/stablyai/orca/pull/16249), and is the better long-term home: Orca's task board, reference links and `orca` CLI integrations are only available to core providers. This plugin covers the day-to-day loop without changes to Orca itself.

Shortcut for Orca is an independent plugin, not made or endorsed by Shortcut or by Orca.

**Your data:** your Shortcut API token stays in Orca's encrypted secrets on your machine and is sent only to Shortcut's API. The plugin sends nothing anywhere else and collects no analytics. Orca shows it as having full access because it runs a worker process to reach Shortcut; [Access](#access) lists exactly what it does.

## Features

- **Story list:** shows one saved view at a time, picked from the dropdown at the top. A view is a named Shortcut search, and the search box below it holds the selected view's search (`owner:<your mention name> !is:done !is:archived` for "My active stories"). Edit it with Shortcut's query syntax (`is:started team:infra "token refresh"`) and press Enter to run it; changes can then be saved to the view, saved as a new view, or discarded, and a search Shortcut rejects is explained under the box. An edited search with no results links to Shortcut's search operator guide. The views button lists every view to reorder, rename, copy its search (to share with a teammate, who pastes it, swaps in their own mention name where needed, presses Enter and saves it as a new view) or delete; deleting the last view brings back the default. The panel reopens on the last view you picked, and "Show more" loads the next page of results. Stories are grouped into collapsible sections by epic. Each row shows its state in colour (blocked in red, waiting in amber, in progress in blue, done in green) and the story type as its icon.
- **Story details:** state, estimate and due date at a glance; owners, requester, epic and labels; a task checklist with progress that you can tick off; the story's pull requests and branches with their status; and the description and comments in tabs. The story, its epic, and its pull requests and branches open in your browser or in Orca's built-in browser.
- **Start a workspace from a story:** creates a worktree named `sc-<id>-<slug>` in the Orca project you pick, and optionally launches an agent (Claude Code, Codex, OpenCode or Gemini) given the story's URL to read the story and its comments; the agent needs its own Shortcut access for that, such as a Shortcut MCP server. No story text goes into the launch prompt. Creation runs in the background; the panel reports when Orca finishes, and a story can't be started twice at once. A story that already has a workspace lists it with a button that switches Orca to it, instead of offering to start another. Its icon shows when its agent is working, and a workspace whose agent is waiting for your permission says so, with a "Review it" button; the status is read whenever the list loads and again when Orca reports a change for one of those workspaces. Workspaces are matched to a story by manual link, by `sc-<id>` in the branch name, and, when Shortcut's GitHub integration is on, by the pull requests and branches Shortcut attached to the story: a workspace whose linked pull request or branch is one of them shows as "Linked by PR #N". Every link has a ×; on a branch-name or pull-request match it removes that match for the story, and linking the workspace by hand restores it. A story that hasn't started moves to its workflow's first started state once the workspace exists, unless that setting is off.
- **Workspace link:** the story for the workspace you're in comes from a manual link if there is one; otherwise from `sc-<id>` in the branch name (or the legacy `ch<id>` as its own path segment, like `user/ch123/fix`), unless Shortcut no longer has that story; otherwise from `sc-<id>` in the title of the workspace's current pull request, when Shortcut confirms the story. Other stories named in that pull request's title show as extras ("+1"). Any other workspace can be linked by hand from a story; branch names with `sc-<id>` are also the convention Shortcut's GitHub and GitLab integrations use to link branches and pull requests.
- **Story updates:** change the workflow state, assign the story to yourself, add or remove owners, change the requester, move the story to another open epic, edit the description (refused if someone changed it in Shortcut meanwhile), and post comments such as a PR link, then edit or delete your own (an edit is refused if the comment changed in Shortcut meanwhile).
- **Agents know their story:** an agent Orca starts in a workspace linked to a story by hand or by `sc-<id>` in its branch gets `SHORTCUT_STORY_ID` and `SHORTCUT_STORY_URL` in its environment. Agents use them when your instructions or tools tell them to, for example a line in `CLAUDE.md` or `AGENTS.md`.
- **Status bar:** shows the focused workspace's story and its state, refreshed every five minutes, when you switch workspaces, and when you change the story from the panel. Pressing it opens that story in the Shortcut panel (through the `orca` CLI; without it, it prints the story's title and URL); a story with an unsaved edit or comment stays open until you save or cancel it.
- **Command:** "Shortcut: open the story of this workspace".

## Install

It needs Orca 1.4.259 or later.

- **From Orca:** Settings → Plugins, search the community marketplace for "Shortcut for Orca", and install it. If the community marketplace isn't there, add it with the URL `https://github.com/stablyai/orca-community-plugins.git` and ref `main`.
- **From the command line:**

  ```sh
  orca plugin install cartodb.shortcut-for-orca
  ```

  Orca stops with `approval_required` and lists the access the plugin asks for (see [Access](#access)). Run the `--approve` command it prints to install.

`orca plugin update cartodb.shortcut-for-orca` installs the newest version. An update that asks for no new access keeps its approval; one that does asks again, and the installed version keeps running until you approve.

To remove it: `orca plugin uninstall cartodb.shortcut-for-orca`.

## Setup

1. Create an API token in Shortcut → Settings → API Tokens.
2. Open the Shortcut panel in the right sidebar and paste the token. Orca stores it in the plugin's encrypted secrets, which need an OS key store. Each person uses their own token.

## Settings

| Setting | Default | Purpose |
| --- | --- | --- |
| Stories per list | 25 | Page size, 1 to 250. |
| Open the workspace's story when you switch workspaces | On | Switching to a workspace with a linked story opens that story. Switching to one without goes back to the list if the panel opened the current story this way; a story you opened yourself stays open. A story with an unsaved edit or comment always stays open. |
| Open links in | Your default browser | Where stories, epics, pull requests and branches open: your default browser or Orca's built-in browser, which keeps its own sign-ins. |
| Instructions for a new-workspace agent | empty | What a launched agent is asked to do. Placeholders: `{id}` `{url}`. The story's URL is added after it unless it already uses `{url}`; text past Orca's 4096-character prompt limit is cut first. |
| Move a story to started when you start its workspace | On | Starting a workspace from a story that hasn't started moves it to its workflow's first started state, such as In Progress. |
| Tell agents their workspace's story | On | Agents started in a workspace linked to a story by hand or by branch name get `SHORTCUT_STORY_ID` and `SHORTCUT_STORY_URL` in their environment. |

## Access

The plugin runs as an Orca trusted worker (a Node.js process with your user's permissions). It:

- calls the Shortcut REST API v3 at `api.app.shortcut.com` with your token;
- lists projects, creates workspaces and starts agents in them through Orca's plugin API;
- runs the `orca` CLI for what that API doesn't offer: `status` to find the command, `worktree list` to match workspaces through their pull requests, `tab create` to open links in Orca's built-in browser, and `plugin list` and `plugin open` to show its own panel. Orca's approval dialog lists the capabilities below, not these CLI calls;
- runs your system's clipboard command (`pbcopy`, `wl-copy`, `xclip`, `xsel` or `clip`) when you copy a story link;
- keeps manual story links in the plugin's own storage, keyed by branch name, so workspaces in different projects that share a branch name share the link. The focused workspace's id tells such workspaces apart when matching pull requests and suggesting a project.

Capabilities requested: `secrets:own`, `settings:own`, `storage:own`, `workspace:read` (the focused workspace and the list of workspaces), `workspace:write` (switching Orca to a story's workspace), `workspace:create` and `agent:launch` (creating a story's workspace and starting its agent), and `agent:read` (following agent status). It needs Orca 1.4.259 or later.

The CLI calls need the `orca` command, found on `PATH` (`orca`, or `orca-ide` on Linux), in the macOS app bundle, or at the path in the `ORCA_CLI` environment variable. On Windows the plugin can't run it (the command is a `.cmd` script that Node can only run through a shell), so matching workspaces through pull requests, opening links in Orca's built-in browser and opening the panel from the status bar are unavailable there. Browsing and updating stories and starting workspaces work everywhere.

## Development

There is no build step; Orca transpiles the TypeScript when it loads.

```sh
orca plugin test . --json      # unit tests for the API client, context, worker and panel
orca plugin check . --json     # renders the panel scenarios in src/panel.check.ts
orca plugin dev watch . --check --json
```

`src/worker.ts` handles the panel's requests, `src/shortcut.ts` is the API client, `src/context.ts` builds workspace names and agent context, and `src/orca-cli.ts` wraps the `orca` CLI.

## License

MIT. See [LICENSE](LICENSE).

Shortcut and the Shortcut logo are trademarks of Shortcut, used here only to identify the service this plugin connects to. This plugin is not affiliated with or endorsed by Shortcut.
