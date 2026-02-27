import {
  Plugin,
  ItemView,
  MarkdownRenderer,
  Notice,
  setIcon,
  Component,
  WorkspaceLeaf,
  TFile,
  TAbstractFile,
  Editor,
  MarkdownView,
} from "obsidian";

const VIEW_TYPE_ROAM_STACK = "roam-stack-sidebar";

// ─── Note data stored for each card in the stack ───

interface StackNote {
  file: TFile;
  path: string;
  component: Component | null;
  noteEl: HTMLElement | null;
  contentEl: HTMLElement | null;
}

// ─── Custom View: renders multiple notes vertically in a scrollable stack ───

class RoamStackView extends ItemView {
  plugin: RoamStackPlugin;
  notes: StackNote[] = [];
  scrollContainer!: HTMLElement;

  constructor(leaf: WorkspaceLeaf, plugin: RoamStackPlugin) {
    super(leaf);
    this.plugin = plugin;
  }

  getViewType(): string {
    return VIEW_TYPE_ROAM_STACK;
  }

  getDisplayText(): string {
    return "Stack";
  }

  getIcon(): string {
    return "layers";
  }

  async onOpen(): Promise<void> {
    this.contentEl.empty();
    this.contentEl.addClass("roam-stack-container");

    // Action buttons in the view header
    this.addAction("trash-2", "Clear all notes", () => this.clearAll());

    this.scrollContainer = this.contentEl.createDiv({ cls: "roam-stack-scroll" });
    this.renderEmptyState();
  }

  async onClose(): Promise<void> {
    for (const note of this.notes) {
      if (note.component) {
        this.removeChild(note.component);
      }
    }
    this.notes = [];
  }

  // ─── State persistence (survives Obsidian restart) ───

  getState(): Record<string, unknown> {
    return { notePaths: this.notes.map((n) => n.path) };
  }

  async setState(state: Record<string, unknown>, result: Record<string, unknown>): Promise<void> {
    await super.setState(state, result);
    if (state && Array.isArray(state.notePaths)) {
      for (const path of state.notePaths) {
        const file = this.app.vault.getAbstractFileByPath(path as string);
        if (file instanceof TFile) {
          await this.addNote(file, false);
        }
      }
    }
  }

  // ─── Stack operations ───

  async addNote(file: TFile, scroll = true): Promise<void> {
    // If already in stack, scroll to it and flash
    const existing = this.notes.find((n) => n.path === file.path);
    if (existing && existing.noteEl) {
      if (scroll) {
        existing.noteEl.scrollIntoView({ behavior: "smooth", block: "start" });
        existing.noteEl.addClass("roam-stack-flash");
        setTimeout(() => existing.noteEl?.removeClass("roam-stack-flash"), 600);
      }
      return;
    }

    // Remove empty state placeholder
    const emptyEl = this.scrollContainer.querySelector(".roam-stack-empty");
    if (emptyEl) emptyEl.remove();

    const noteData: StackNote = {
      file,
      path: file.path,
      component: null,
      noteEl: null,
      contentEl: null,
    };
    this.notes.push(noteData);
    await this.renderNote(noteData);

    if (scroll && noteData.noteEl) {
      noteData.noteEl.scrollIntoView({ behavior: "smooth", block: "start" });
    }

    // Save state so it persists
    this.app.workspace.requestSaveLayout();
  }

  removeNote(path: string): void {
    const index = this.notes.findIndex((n) => n.path === path);
    if (index === -1) return;

    const note = this.notes[index];
    if (note.component) {
      this.removeChild(note.component);
    }
    if (note.noteEl) {
      note.noteEl.remove();
    }
    this.notes.splice(index, 1);

    if (this.notes.length === 0) {
      this.renderEmptyState();
    }

    this.app.workspace.requestSaveLayout();
  }

  clearAll(): void {
    for (const note of this.notes) {
      if (note.component) {
        this.removeChild(note.component);
      }
    }
    this.notes = [];
    this.scrollContainer.empty();
    this.renderEmptyState();
    this.app.workspace.requestSaveLayout();
  }

  // ─── Rendering ───

  renderEmptyState(): void {
    const emptyEl = this.scrollContainer.createDiv({ cls: "roam-stack-empty" });
    emptyEl.createEl("p", { text: "No notes in stack." });
    emptyEl.createEl("p", {
      cls: "roam-stack-empty-hint",
      text: "Use the ribbon icon or command palette to add notes.",
    });
  }

  async renderNote(noteData: StackNote): Promise<void> {
    const { file } = noteData;

    const noteEl = this.scrollContainer.createDiv({ cls: "roam-stack-note" });
    noteData.noteEl = noteEl;

    // ── Header bar ──
    const headerEl = noteEl.createDiv({ cls: "roam-stack-note-header" });

    const titleEl = headerEl.createEl("span", {
      cls: "roam-stack-note-title",
      text: file.basename,
    });
    titleEl.setAttribute("title", file.path);
    titleEl.addEventListener("click", () => {
      // Open the note in the main editor area
      this.app.workspace.getLeaf(false).openFile(file);
    });

    const closeBtn = headerEl.createDiv({ cls: "roam-stack-note-close" });
    setIcon(closeBtn, "x");
    closeBtn.setAttribute("aria-label", "Remove from stack");
    closeBtn.addEventListener("click", () => {
      this.removeNote(file.path);
    });

    // ── Content area ──
    // These classes replicate Obsidian's reading-view container so the
    // theme + core CSS style lists, callouts, embeds, tags, etc.
    const contentEl = noteEl.createDiv({
      cls: [
        "roam-stack-note-content",
        "markdown-preview-view",
        "markdown-rendered",
        "show-indentation-guide",
        "allow-fold-lists",
        "allow-fold-headings",
        "node-insert-event",
      ].join(" "),
    });
    noteData.contentEl = contentEl;

    await this.renderNoteContent(noteData);
  }

  async renderNoteContent(noteData: StackNote): Promise<void> {
    const { file, contentEl } = noteData;
    if (!contentEl) return;

    // Clean up previous render component
    if (noteData.component) {
      this.removeChild(noteData.component);
    }
    contentEl.empty();

    const comp = new Component();
    noteData.component = comp;
    this.addChild(comp);

    try {
      const markdown = await this.app.vault.cachedRead(file);
      await MarkdownRenderer.render(this.app, markdown, contentEl, file.path, comp);
    } catch (e) {
      contentEl.createEl("p", {
        cls: "roam-stack-render-error",
        text: "Could not render note content.",
      });
      console.error("Roam Stack: render error", e);
      return;
    }

    // Override internal link clicks → add to stack instead of navigating
    contentEl.querySelectorAll("a.internal-link").forEach((linkEl) => {
      linkEl.addEventListener("click", (evt: Event) => {
        evt.preventDefault();
        evt.stopPropagation();
        const anchor = linkEl as HTMLAnchorElement;
        const href = anchor.getAttribute("data-href") || anchor.getAttribute("href");
        if (!href) return;

        const destFile = this.app.metadataCache.getFirstLinkpathDest(href, file.path);
        if (destFile) {
          this.addNote(destFile);
        } else {
          new Notice(`Could not resolve: ${href}`);
        }
      });
    });
  }

  async refreshNote(path: string): Promise<void> {
    const noteData = this.notes.find((n) => n.path === path);
    if (!noteData) return;

    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) {
      this.removeNote(path);
      return;
    }
    noteData.file = file;
    await this.renderNoteContent(noteData);
  }
}

// ─── Plugin: registers view, commands, and vault event listeners ───

export default class RoamStackPlugin extends Plugin {
  async onload(): Promise<void> {
    // Register the custom stacking view
    this.registerView(VIEW_TYPE_ROAM_STACK, (leaf) => new RoamStackView(leaf, this));

    // Ribbon icon
    this.addRibbonIcon("layers", "Add note to stack sidebar", () => {
      this.addCurrentNoteToStack().catch(console.error);
    });

    // Command: add current note
    this.addCommand({
      id: "add-current-note-to-stack",
      name: "Add current note to stack sidebar",
      callback: () => {
        this.addCurrentNoteToStack().catch(console.error);
      },
    });

    // Command: add link under cursor
    this.addCommand({
      id: "add-link-under-cursor-to-stack",
      name: "Add link under cursor to stack sidebar",
      editorCallback: (editor: Editor, view: MarkdownView) => {
        this.addLinkUnderCursorToStack(editor, view).catch(console.error);
      },
    });

    // Command: clear stack
    this.addCommand({
      id: "clear-stack-sidebar",
      name: "Clear all notes from stack sidebar",
      callback: () => {
        const view = this.getStackView();
        if (view) view.clearAll();
      },
    });

    // Live-update notes in the stack when their source file changes
    this.registerEvent(
      this.app.vault.on("modify", (file: TAbstractFile) => {
        if (file instanceof TFile) {
          const view = this.getStackView();
          if (view) view.refreshNote(file.path);
        }
      })
    );

    // Keep paths in sync when files are renamed
    this.registerEvent(
      this.app.vault.on("rename", (file: TAbstractFile, oldPath: string) => {
        const view = this.getStackView();
        if (!view) return;
        const note = view.notes.find((n) => n.path === oldPath);
        if (note && file instanceof TFile) {
          note.path = file.path;
          note.file = file;
          const titleEl = note.noteEl?.querySelector(".roam-stack-note-title");
          if (titleEl) titleEl.textContent = file.basename;
        }
      })
    );

    // Remove notes whose files are deleted
    this.registerEvent(
      this.app.vault.on("delete", (file: TAbstractFile) => {
        const view = this.getStackView();
        if (view) view.removeNote(file.path);
      })
    );
  }

  onunload(): void {
    this.app.workspace.detachLeavesOfType(VIEW_TYPE_ROAM_STACK);
  }

  // ─── Helpers ───

  getStackView(): RoamStackView | null {
    const leaves = this.app.workspace.getLeavesOfType(VIEW_TYPE_ROAM_STACK);
    return leaves.length > 0 ? (leaves[0].view as RoamStackView) : null;
  }

  async ensureStackView(): Promise<RoamStackView> {
    const existing = this.getStackView();
    if (existing) {
      this.app.workspace.revealLeaf(existing.leaf);
      return existing;
    }

    const leaf = this.app.workspace.getRightLeaf(false);
    if (!leaf) throw new Error("Could not create sidebar leaf");
    await leaf.setViewState({ type: VIEW_TYPE_ROAM_STACK, active: true });
    this.app.workspace.revealLeaf(leaf);
    return leaf.view as RoamStackView;
  }

  async addCurrentNoteToStack(): Promise<void> {
    const file = this.app.workspace.getActiveFile();
    if (!file) {
      new Notice("No active note to add to stack.");
      return;
    }
    const view = await this.ensureStackView();
    if (view && view.addNote) {
      await view.addNote(file);
    }
  }

  async addLinkUnderCursorToStack(editor: Editor, editorView: MarkdownView): Promise<void> {
    const cursor = editor.getCursor();
    const line = editor.getLine(cursor.line);

    const linkText = this.getWikiLinkAtPosition(line, cursor.ch);
    if (!linkText) {
      new Notice("No wikilink under cursor.");
      return;
    }

    const sourcePath = editorView.file?.path;
    if (!sourcePath) return;

    const destFile = this.app.metadataCache.getFirstLinkpathDest(linkText, sourcePath);
    if (!destFile) {
      new Notice(`Could not resolve link: ${linkText}`);
      return;
    }

    const view = await this.ensureStackView();
    if (view && view.addNote) {
      await view.addNote(destFile);
    }
  }

  getWikiLinkAtPosition(line: string, ch: number): string | null {
    const start = line.lastIndexOf("[[", ch);
    if (start === -1) return null;

    const end = line.indexOf("]]", ch);
    if (end === -1 || end <= start) return null;

    const inside = line.substring(start + 2, end);
    if (!inside.trim()) return null;

    const pipeIndex = inside.indexOf("|");
    const target = pipeIndex === -1 ? inside : inside.substring(0, pipeIndex);
    return target.trim();
  }
}
