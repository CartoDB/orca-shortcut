<h1 align="center">
  <img src="assets/icon.png" width="96" alt=""><br>
  Shortcut for Orca
</h1>

<p align="center">Your <a href="https://shortcut.com">Shortcut</a> stories in <a href="https://www.onorca.dev">Orca</a>'s sidebar, tied to the workspaces and agents working on them.</p>

![A story with its workspaces, tasks, pull request and description](assets/screenshot-2.png)

<table>
  <tr>
    <td width="50%"><img src="assets/screenshot-1.png" alt="Stories grouped by epic"></td>
    <td width="50%"><img src="assets/screenshot-3.png" alt="Starting a workspace, with the story's details open"></td>
  </tr>
</table>

## What it does

- 🔎 **Browse:** your saved Shortcut searches, grouped by epic, with every story's state and type at a glance. Tweak a search in Shortcut's own syntax and keep it as a view.
- 🚀 **Start work:** one story, one fresh `sc-<id>-<slug>` worktree, with an agent handed the story's URL. Unstarted stories move to started for you.
- 📍 **Know your story:** the workspace you're in shows its story in the panel and status bar, matched by manual link, `sc-<id>` in the branch, or the PR title. Every workspace on a story is one click away.
- ✏️ **Update in place:** state, owners, requester, epic, tasks, description and comments, without leaving Orca. Description and comment edits never overwrite changes made in Shortcut meanwhile.

> [!NOTE]
> Agents read the story themselves, so they need their own Shortcut access, such as the [Shortcut MCP server](https://mcp.shortcut.com/mcp). No story text goes into the launch prompt.

## Install

```sh
orca plugin install cartodb.shortcut-for-orca
```

Or install it from **Settings → Plugins → community marketplace**. Orca lists the access the plugin asks for and prints an `--approve` command. Then paste a Shortcut API token (**Shortcut → Settings → API Tokens**) into the panel.

> [!IMPORTANT]
> Needs Orca 1.4.259 or later and its `orca` CLI, which the plugin finds on `PATH` (`orca`, or `orca-ide` on Linux), inside the macOS app, or at `ORCA_CLI`. Without the CLI, pull request matching, opening links in Orca's browser and opening the panel from the status bar are unavailable, as they are on Windows.

> [!TIP]
> Your token stays in Orca's encrypted secrets and goes only to `api.app.shortcut.com`. The plugin collects no analytics and sends nothing anywhere else.

<details>
<summary><b>Settings</b></summary>

| Setting | Default |
| --- | --- |
| Stories per list | 25 |
| Move a story to started when you start its workspace | On |
| Instructions for a new-workspace agent (`{id}`, `{url}`; the story's URL is always included) | Built-in |
| Open the workspace's story when you switch workspaces | On |
| Open links in (your default browser or Orca's built-in browser) | Your default browser |

</details>

<details>
<summary><b>Access</b></summary>

- Orca shows "Full access" because the plugin runs a worker process, which is how it reaches Shortcut.
- It asks for `secrets:own`, `settings:own`, `storage:own`, `workspace:read`, `workspace:write`, `workspace:create` and `agent:launch`.
- The `orca` CLI matches workspaces through pull requests, opens links in Orca's browser and opens the panel from the status bar. Windows can't run it, so those three are unavailable there.
- Manual links live in the plugin's storage, keyed by branch name.

</details>

<details>
<summary><b>Development</b></summary>

No build step: Orca transpiles the TypeScript.

```sh
orca plugin test .                          # unit tests
orca plugin check .                         # renders the scenarios in src/panel.check.ts
orca plugin shot . --scenario shot-story    # draws the panel used in a screenshot, from made-up stories
```

</details>

---

<sub>MIT licensed. An independent plugin, not affiliated with or endorsed by Shortcut or Orca. Native Shortcut support in Orca is proposed in <a href="https://github.com/stablyai/orca/issues/16248">stablyai/orca#16248</a>.</sub>
