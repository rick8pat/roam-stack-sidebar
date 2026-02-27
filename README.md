# Roam Stack Sidebar

An [Obsidian](https://obsidian.md) plugin that adds a stacking sidebar where you can open multiple notes vertically — inspired by Roam Research's sidebar.

## Features

- **Stack notes vertically** in a scrollable sidebar panel
- **Click internal links** inside stacked notes to add them to the stack (instead of navigating away)
- **Live updates** — edits to a note are reflected in the stack in real time
- **State persistence** — your stack survives Obsidian restarts
- **File tracking** — handles renames and deletions gracefully
- **Flash highlight** — re-adding a note already in the stack scrolls to it with a visual flash

## Usage

- Click the **layers** ribbon icon (or use the command palette) to add the active note to the stack
- **Commands:**
  - `Add current note to stack sidebar`
  - `Add link under cursor to stack sidebar`
  - `Clear all notes from stack sidebar`
- Click a note title in the stack header to open it in the main editor
- Click the **X** button to remove a note from the stack
- Click the **trash** icon in the view header to clear the entire stack

## Installation

### Via BRAT (recommended for beta)

1. Install [BRAT](https://github.com/TfTHacker/obsidian42-brat) from Community Plugins
2. Open BRAT settings → **Add Beta Plugin**
3. Enter: `rick8pat/roam-stack-sidebar`
4. Enable the plugin in Settings → Community Plugins

### Manual

1. Download `main.js`, `manifest.json`, and `styles.css` from the [latest release](https://github.com/rick8pat/roam-stack-sidebar/releases/latest)
2. Create a folder: `<vault>/.obsidian/plugins/roam-stack-sidebar/`
3. Copy the three files into that folder
4. Enable the plugin in Settings → Community Plugins

## Development

```bash
npm install
npm run dev    # build with inline source maps
npm run build  # production build
```

## License

[MIT](LICENSE)
