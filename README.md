# Obviously Needed Opencode Context Window Plugin

Choose how much input a model can use without leaving the chat. Click the token count beside the model name, pick a size, and keep working. OpenCode remembers the choice for that provider and model.

<p align="center">
  <img src="docs/picker.png" width="570" alt="OpenCode Desktop showing the context window menu beside GPT-6.3 Astra. The menu offers 128K, 272K (Default), 500K, 872K (Maximum), Custom, and Refresh limits.">
</p>

**OpenCode Desktop 2.6.7** · **Native toolbar menu** · **No build step**

## Install

Use the OpenCode CLI that matches your desktop app. Your Git account needs read access to this private repository.

```sh
opencode plugin add git+https://github.com/gfsaaser24/obviously-needed-opencode-context-window-plugin.git
```

On Windows, if `opencode --version` shows an older CLI, use the one bundled with Desktop. In PowerShell:

```powershell
& "$env:LOCALAPPDATA\Programs\@opencode-aidesktop\opencode-cli.exe" plugin add git+https://github.com/gfsaaser24/obviously-needed-opencode-context-window-plugin.git
```

1. In Desktop, approve **Obviously Needed Opencode Context Window Plugin** when prompted.
2. Open a chat or a draft. Look for the token count beside the model and reasoning controls.
3. Click the number. A check mark shows the active window.

If the control is missing, open **Settings → Extensions → Plugins** on the local server. Enable the plugin and select **Reload**. A new version can ask for approval again.

## Choose a window

| Action | Result |
| --- | --- |
| Pick a preset | Sets the input budget for the selected provider and model. |
| **Custom…** | Accepts whole token counts such as `384000`, `384,000`, or `384K`. `K` means 1,000 and `M` means 1,000,000. |
| **Refresh limits** | Rechecks the catalog for the selected model. It sends no chat prompt. |
| Switch models | Shows that model’s saved window, or its current OpenCode limit on first use. |

**Example:** A task needs more history than the 272K default shown above. Choose **500K**. With OpenCode’s default 15% reserve, automatic compaction starts near 425K tokens. The toolbar shows the 500K input budget. The Context panel shows how much the chat has used.

The setting applies to chats using the same provider and model. Fast and Ultrafast entries have their own model IDs. Changing reasoning effort alone keeps the same window. Larger windows may use more of your plan or enter a higher price tier.

## What happens to an open chat?

OpenCode reloads the model catalog and uses the new limit on the next model call. Your chat stays open. The output limit stays the same.

- **During a reply:** If you shrink the window, you can wait for the turn to finish or cancel. Keep the chat open while waiting.
- **If the chat is too large:** The picker asks before OpenCode summarizes older messages. It waits for the summary to finish and checks the size again before applying the smaller window. The saved transcript stays intact.
- **If the instructions and tools alone exceed the new size:** Choose a larger window, or disable unused skills and tools and start a new chat.

The picker uses OpenCode’s default reserve to decide when to offer compaction. A custom `compaction.buffer` or `compaction.auto` setting can change when OpenCode itself compacts.

## Where the numbers come from

The menu shows **input tokens**. The total context window can be larger because the provider may reserve room for the reply. The picker checks the effective input limit after a change and saves it only if OpenCode accepts it.

| Source | What the picker uses |
| --- | --- |
| **Codex** | For OpenAI with ChatGPT sign-in, a matching Codex catalog entry supplies the default and maximum. **Refresh limits** runs `codex debug models` when available. |
| **OpenCode** | The provider’s catalog input limit, bounded by the total context window. If the catalog gives only a total window, the picker uses that figure. |
| **No published limit** | The menu leaves size editing unavailable. Try **Refresh limits** after connecting or updating the provider. |

Presets are suggested budgets within the reported maximum. The plugin cannot increase a provider’s capacity. If a setting will not stick, check `providers.<provider>.models.<model>.limit` in your global and project configuration. Explicit limits can take priority.

## Permissions and storage

The desktop component requests `server-rpc` to call the plugin’s server methods. Preferences live in OpenCode’s plugin storage as a provider/model pair and a token count. The picker does not rewrite your project configuration or store chat text.

The optional Codex lookup reads `models_cache.json` under `CODEX_HOME` or `~/.codex`. The manual refresh uses your local Codex CLI, which can contact OpenAI. If the refresh fails, the picker uses available cached or catalog data.

## Update or remove

Check for updates, then update the package:

```sh
opencode plugin check
opencode plugin update git+https://github.com/gfsaaser24/obviously-needed-opencode-context-window-plugin.git
```

To uninstall:

```sh
opencode plugin remove git+https://github.com/gfsaaser24/obviously-needed-opencode-context-window-plugin.git
```

Removing the plugin stops it from applying saved windows. The switch in Desktop controls only the toolbar interface.

## Develop locally

Use Node.js 22 or newer and npm. From the repository root:

```sh
npm ci
npm run check
```

The checks cover token parsing, catalog limits, saving and restoring windows, and the toolbar’s confirmation flows. The package preview lists the files OpenCode will receive.

For local development, add the absolute checkout path to the existing `plugins` array in `opencode.json`. Use one installation at a time.

```json
{
  "plugins": ["/absolute/path/to/obviously-needed-opencode-context-window-plugin"]
}
```

The package exports the server (`.`), the RPC contract (`./rpc`), and the Desktop manifest (`./gui-experimental`). The GUI targets contract `1.22` and mounts at `composer.toolbar`.

[OpenCode plugin format](https://opencode.ai/docs/build/plugins/) · [Desktop plugin API](https://opencode.ai/docs/build/plugins/gui/) · [How OpenCode calculates the window](https://opencode.ai/docs/compaction/#window)
