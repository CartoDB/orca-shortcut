<h1 align="center">
  <img src="assets/icon.png" width="96" alt=""><br>
  Shortcut for Orca
</h1>

<p align="center">Your <a href="https://shortcut.com">Shortcut</a> stories in <a href="https://www.onorca.dev">Orca</a>'s sidebar, tied to the workspaces and agents working on them.</p>

![A story with two workspaces: one with its agent working, one waiting for permission](assets/screenshot-2.png)

<table>
  <tr>
    <td width="50%"><img src="assets/screenshot-1.png" alt="Stories grouped by epic"></td>
    <td width="50%"><img src="assets/screenshot-3.png" alt="Starting a workspace, with the story's details open"></td>
  </tr>
</table>

## What it does

| | |
| --- | --- |
| **Browse** | Saved Shortcut searches as views, grouped by epic, with each story's state and type at a glance. Edit a search in Shortcut's query syntax and save it as a view. |
| **Start work** | Creates a `sc-<id>-<slug>` worktree in the Orca project you pick and launches Claude Code, Codex, OpenCode or Gemini with the story's URL. A story that hasn't started moves to its first started state. |
| **Follow agents** | Each story lists its workspaces. The row icon shows a working agent, and one waiting for your permission gets a **Review it** button. |
| **Know your story** | The focused workspace's story shows in the panel and the status bar, found by manual link, `sc-<id>` in the branch, or the pull request title. Agents started there get `SHORTCUT_STORY_ID` and `SHORTCUT_STORY_URL`. |
| **Update in place** | State, owners, requester, epic, tasks, description and comments. Edits are refused if someone changed the same text in Shortcut meanwhile. |

> [!NOTE]
> Agents read the story themselves, so they need their own Shortcut access, such as a Shortcut MCP server. No story text goes into the launch prompt.

## Install

```sh
orca plugin install cartodb.shortcut-for-orca
```

Or install it from **Settings → Plugins → community marketplace**. Orca lists the access the plugin asks for and prints an `--approve` command. Then paste a Shortcut API token (**Shortcut → Settings → API Tokens**) into the panel.

> [!IMPORTANT]
> Needs Orca 1.4.259 or later.

> [!TIP]
> Your token stays in Orca's encrypted secrets and goes only to `api.app.shortcut.com`. The plugin collects no analytics and sends nothing anywhere else.

<details>
<summary><b>Settings</b></summary>

| Setting | Default |
| --- | --- |
| Stories per list | 25 |
| Move a story to started when you start its workspace | On |
| Instructions for a new-workspace agent (`{id}`, `{url}`; the story's URL is always included) | Built-in |
| Tell agents their workspace's story | On |
| Open the workspace's story when you switch workspaces | On |
| Open links in | Your default browser, or Orca's built-in browser |

</details>

<details>
<summary><b>Access</b></summary>

- Orca shows "Full access" because the plugin runs a worker process, which is how it reaches Shortcut.
- It asks for `secrets:own`, `settings:own`, `storage:own`, `workspace:read`, `workspace:write`, `workspace:create`, `agent:launch` and `agent:read`.
- The `orca` CLI matches workspaces through pull requests, opens links in Orca's browser and opens the panel from the status bar. Windows can't run it, so those three are unavailable there.
- Manual links live in the plugin's storage, keyed by branch name.

</details>

<details>
<summary><b>Development</b></summary>

No build step: Orca transpiles the TypeScript.

```sh
orca plugin test .                          # unit tests
orca plugin check .                         # renders the scenarios in src/panel.check.ts
orca plugin shot . --scenario shot-story    # redraws a screenshot from made-up stories
```

</details>

---

<sub>MIT licensed. An independent plugin, not affiliated with or endorsed by Shortcut or Orca. Native Shortcut support in Orca is proposed in <a href="https://github.com/stablyai/orca/issues/16248">stablyai/orca#16248</a>.</sub>
