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
  // null  = preview mode; non-null = edit mode (single source of truth)
  editLeaf: WorkspaceLeaf | null;
}

// ─── Custom View ───

class RoamStackView extends ItemView {
  plugin: RoamStackPlugin;
  notes: StackNote[] = [];
  scrollContainer!: HTMLElement;

  // Per-note debounce timers for external file-change refresh
  private refreshTimers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(leaf: WorkspaceLeaf, plugin: RoamStackPlugin) {
    super(leaf);
    this.plugin = plugin;
  }

  getViewType() { return VIEW_TYPE_ROAM_STACK; }
  getDisplayText() { return "Stack"; }
  getIcon() { return "layers"; }

  async onOpen(): Promise<void> {
    this.contentEl.empty();
    this.contentEl.addClass("roam-stack-container");
    this.addAction("trash-2", "Clear all notes", () => this.clearAll());
    this.scrollContainer = this.contentEl.createDiv({ cls: "roam-stack-scroll" });
    this.renderEmptyState();
  }

  async onClose(): Promise<void> {
    for (const timer of this.refreshTimers.values()) clearTimeout(timer);
    this.refreshTimers.clear();
    for (const note of this.notes) await this.teardownNote(note);
    this.notes = [];
  }

  // ─── State persistence ───

  getState(): Record<string, unknown> {
    return { notePaths: this.notes.map((n) => n.path) };
  }

  async setState(state: Record<string, unknown>, result: Record<string, unknown>): Promise<void> {
    await super.setState(state, result);
    if (state && Array.isArray(state.notePaths)) {
      for (const path of state.notePaths) {
        const file = this.app.vault.getAbstractFileByPath(path as string);
        if (file instanceof TFile) await this.addNote(file, false);
      }
    }
  }

  // ─── Stack operations ───

  async addNote(file: TFile, scroll = true): Promise<void> {
    const existing = this.notes.find((n) => n.path === file.path);
    if (existing && existing.noteEl) {
      if (scroll) {
        existing.noteEl.scrollIntoView({ behavior: "smooth", block: "start" });
        existing.noteEl.addClass("roam-stack-flash");
        setTimeout(() => existing.noteEl?.removeClass("roam-stack-flash"), 600);
      }
      return;
    }

    this.scrollContainer.querySelector(".roam-stack-empty")?.remove();

    const noteData: StackNote = {
      file, path: file.path,
      component: null, noteEl: null, contentEl: null,
      editLeaf: null,
    };
    this.notes.push(noteData);
    await this.renderNote(noteData);

    if (scroll && noteData.noteEl) {
      noteData.noteEl.scrollIntoView({ behavior: "smooth", block: "start" });
    }

    this.app.workspace.requestSaveLayout();
  }

  async removeNote(path: string): Promise<void> {
    const index = this.notes.findIndex((n) => n.path === path);
    if (index === -1) return;

    const note = this.notes[index];
    this.cancelRefresh(path);
    await this.teardownNote(note);
    note.noteEl?.remove();
    this.notes.splice(index, 1);

    if (this.notes.length === 0) this.renderEmptyState();
    this.app.workspace.requestSaveLayout();
  }

  async clearAll(): Promise<void> {
    for (const path of this.notes.map((n) => n.path)) this.cancelRefresh(path);
    for (const note of this.notes) await this.teardownNote(note);
    this.notes = [];
    this.scrollContainer.empty();
    this.renderEmptyState();
    this.app.workspace.requestSaveLayout();
  }

  /** Cancel any pending debounced refresh for a given path. */
  private cancelRefresh(path: string): void {
    const timer = this.refreshTimers.get(path);
    if (timer) { clearTimeout(timer); this.refreshTimers.delete(path); }
  }

  /** Unload the render component and detach any active edit leaf. */
  private async teardownNote(note: StackNote): Promise<void> {
    if (note.editLeaf) await this.detachEditLeaf(note);
    if (note.component) { this.removeChild(note.component); note.component = null; }
  }

  /**
   * Unload the current preview component and clear the content area.
   * Call this before re-rendering or switching to edit mode.
   */
  private clearPreviewComponent(noteData: StackNote): void {
    if (noteData.component) {
      this.removeChild(noteData.component);
      noteData.component = null;
    }
    noteData.contentEl?.empty();
  }

  // ─── Rendering ───

  renderEmptyState(): void {
    const el = this.scrollContainer.createDiv({ cls: "roam-stack-empty" });
    el.createEl("p", { text: "No notes in stack." });
    el.createEl("p", { cls: "roam-stack-empty-hint", text: "Use the ribbon icon or command palette to add notes." });
  }

  async renderNote(noteData: StackNote): Promise<void> {
    const { file } = noteData;

    const noteEl = this.scrollContainer.createDiv({ cls: "roam-stack-note" });
    noteData.noteEl = noteEl;

    // ── Header ──
    const headerEl = noteEl.createDiv({ cls: "roam-stack-note-header" });

    const titleEl = headerEl.createEl("span", {
      cls: "roam-stack-note-title",
      text: file.basename,
    });
    titleEl.setAttribute("title", file.path);
    titleEl.addEventListener("click", () => {
      this.app.workspace.getLeaf(false).openFile(file);
    });

    const editBtn = headerEl.createDiv({ cls: "roam-stack-note-action roam-stack-edit-btn" });
    this.setEditButton(editBtn, false);
    editBtn.addEventListener("click", () => this.toggleEdit(noteData));

    const closeBtn = headerEl.createDiv({ cls: "roam-stack-note-action" });
    setIcon(closeBtn, "x");
    closeBtn.setAttribute("aria-label", "Remove from stack");
    closeBtn.addEventListener("click", () => this.removeNote(file.path));

    // ── Content area ──
    noteData.contentEl = noteEl.createDiv({ cls: "roam-stack-note-content" });

    await this.renderNoteContent(noteData);
  }

  // ─── Preview rendering ───

  async renderNoteContent(noteData: StackNote): Promise<void> {
    const { file, contentEl } = noteData;
    if (!contentEl) return;

    this.clearPreviewComponent(noteData);

    // Recreate Obsidian's reading-view DOM hierarchy exactly so every
    // theme / core CSS selector matches a normal reading-view leaf:
    //   .markdown-reading-view
    //     .markdown-preview-view  (+ standard classes)
    //       .markdown-preview-sizer  ← content renders here
    const readingViewEl = contentEl.createDiv({ cls: "markdown-reading-view" });
    const previewEl = readingViewEl.createDiv({
      cls: [
        "markdown-preview-view",
        "markdown-rendered",
        "show-indentation-guide",
        "allow-fold-lists",
        "allow-fold-headings",
        "node-insert-event",
        "is-readable-line-width",
      ].join(" "),
    });
    const sizerEl = previewEl.createDiv({
      cls: "markdown-preview-sizer markdown-preview-section",
    });

    const comp = new Component();
    noteData.component = comp;
    this.addChild(comp);

    // ── Try embed registry first (same engine as ![[note]] transclusions) ──
    // Gives full fidelity: properties, interactive checkboxes, Dataview,
    // nested embeds, canvas, etc.
    // app.embedRegistry is an internal Obsidian API (not in public types).
    const embedCreator = (this.app as any).embedRegistry?.getEmbedCreator?.(file);

    if (embedCreator) {
      try {
        const embed = embedCreator(
          {
            app: this.app,
            linktext: file.path,
            sourcePath: file.path,
            file,
            owner: comp,
            containerEl: sizerEl,
            depth: 0,
            displayMode: true,
            showInline: false,
          },
          file,
          ""
        );

        if (embed) {
          comp.addChild(embed);
          if (embed.containerEl && embed.containerEl.parentElement !== sizerEl) {
            sizerEl.appendChild(embed.containerEl);
          }
          await embed.loadFile?.();
          this.interceptLinks(embed.containerEl ?? sizerEl, file);
          return;
        }
      } catch (e) {
        console.warn("Roam Stack: embedRegistry failed, falling back to MarkdownRenderer", e);
      }
    }

    // ── Fallback: MarkdownRenderer.render ──
    try {
      const markdown = await this.app.vault.cachedRead(file);
      await MarkdownRenderer.render(this.app, markdown, sizerEl, file.path, comp);
    } catch (e) {
      sizerEl.createEl("p", { cls: "roam-stack-render-error", text: "Could not render note content." });
      console.error("Roam Stack: render error", e);
      return;
    }

    this.interceptLinks(sizerEl, file);
  }

  private interceptLinks(container: HTMLElement, sourceFile: TFile): void {
    container.querySelectorAll("a.internal-link").forEach((linkEl) => {
      linkEl.addEventListener("click", (evt: Event) => {
        evt.preventDefault();
        evt.stopPropagation();
        const anchor = linkEl as HTMLAnchorElement;
        const href = anchor.getAttribute("data-href") || anchor.getAttribute("href");
        if (!href) return;

        const destFile = this.app.metadataCache.getFirstLinkpathDest(href, sourceFile.path);
        if (destFile) {
          this.addNote(destFile);
        } else {
          new Notice(`Could not resolve: ${href}`);
        }
      });
    });
  }

  // ─── Inline edit mode ───

  async toggleEdit(noteData: StackNote): Promise<void> {
    const editBtn = noteData.noteEl?.querySelector<HTMLElement>(".roam-stack-edit-btn");
    const enteringEdit = noteData.editLeaf === null;

    if (enteringEdit) {
      noteData.noteEl?.addClass("roam-stack-note--editing");
      this.setEditButton(editBtn ?? null, true);
      await this.showEditMode(noteData);
    } else {
      noteData.noteEl?.removeClass("roam-stack-note--editing");
      this.setEditButton(editBtn ?? null, false);
      await this.detachEditLeaf(noteData);
      await this.renderNoteContent(noteData);
    }
  }

  /** Update the edit button's icon and aria-label to reflect current mode. */
  private setEditButton(btn: HTMLElement | null, isEditing: boolean): void {
    if (!btn) return;
    setIcon(btn, isEditing ? "eye" : "pencil");
    btn.setAttribute("aria-label", isEditing ? "Switch to preview" : "Edit note");
  }

  async showEditMode(noteData: StackNote): Promise<void> {
    const { file, contentEl } = noteData;
    if (!contentEl) return;

    this.clearPreviewComponent(noteData);

    // When the user clicks our edit button, the SIDEBAR leaf is active — not
    // the main note. We must fetch the main workspace's most-recent leaf via
    // rootSplit (internal API) before creating the ghost tab, so we restore
    // the correct leaf afterwards instead of accidentally "restoring" the sidebar.
    const rootSplit = (this.app.workspace as any).rootSplit;
    const prevMainLeaf: WorkspaceLeaf | null = rootSplit
      ? (this.app.workspace.getMostRecentLeaf as Function)(rootSplit)
      : this.app.workspace.getMostRecentLeaf();

    // Create the ghost leaf and — synchronously, before any repaint — hide its
    // chrome and switch the main workspace back to prevMainLeaf.
    // We keep containerEl in the DOM (not detached) so openFile initialises
    // correctly; detaching it caused openFile to fall back to the active leaf.
    const editLeaf = this.app.workspace.getLeaf("tab");
    editLeaf.containerEl.style.display = "none";
    // leaf.tabHeaderEl is an internal Obsidian property (not in public types)
    const tabHeader = (editLeaf as any).tabHeaderEl as HTMLElement | undefined;
    if (tabHeader) tabHeader.style.display = "none";
    if (prevMainLeaf) this.app.workspace.revealLeaf(prevMainLeaf);

    await editLeaf.openFile(file, { state: { mode: "source" } });
    noteData.editLeaf = editLeaf;

    const view = editLeaf.view as MarkdownView;
    contentEl.appendChild(view.contentEl);
    contentEl.addClass("roam-stack-note-content--editing");
  }

  /**
   * Return the editor's contentEl to its leaf, then detach and destroy the leaf.
   * Must be called before re-rendering preview or removing the card.
   */
  private async detachEditLeaf(noteData: StackNote): Promise<void> {
    const { editLeaf, contentEl } = noteData;
    if (!editLeaf) return;

    const view = editLeaf.view as MarkdownView;

    // Restore contentEl to its leaf before detaching so view.onunload can
    // cleanly tear down the CM6 editor without leaving orphaned DOM nodes.
    view.containerEl.appendChild(view.contentEl);

    // detach() destroys the view, removes the leaf from the workspace,
    // and cleans up the (still-hidden) ghost tab entirely.
    editLeaf.detach();
    noteData.editLeaf = null;

    contentEl?.removeClass("roam-stack-note-content--editing");
  }

  // ─── Refresh on external file change ───

  refreshNote(path: string): void {
    const noteData = this.notes.find((n) => n.path === path);
    // Don't clobber the active editor; skip if not in stack
    if (!noteData || noteData.editLeaf !== null) return;

    // Debounce: wait for rapid writes (auto-save, batch edits) to settle
    this.cancelRefresh(path);
    this.refreshTimers.set(path, setTimeout(() => {
      this.refreshTimers.delete(path);
      const file = this.app.vault.getAbstractFileByPath(path);
      if (!(file instanceof TFile)) { this.removeNote(path); return; }
      noteData.file = file;
      this.renderNoteContent(noteData).catch(console.error);
    }, 300));
  }
}

// ─── Plugin ───

export default class RoamStackPlugin extends Plugin {
  async onload(): Promise<void> {
    this.registerView(VIEW_TYPE_ROAM_STACK, (leaf) => new RoamStackView(leaf, this));

    this.addRibbonIcon("layers", "Add note to stack sidebar", () => {
      this.addCurrentNoteToStack().catch(console.error);
    });

    this.addCommand({
      id: "add-current-note-to-stack",
      name: "Add current note to stack sidebar",
      callback: () => this.addCurrentNoteToStack().catch(console.error),
    });

    this.addCommand({
      id: "add-link-under-cursor-to-stack",
      name: "Add link under cursor to stack sidebar",
      editorCallback: (editor: Editor, view: MarkdownView) => {
        this.addLinkUnderCursorToStack(editor, view).catch(console.error);
      },
    });

    this.addCommand({
      id: "clear-stack-sidebar",
      name: "Clear all notes from stack sidebar",
      callback: () => this.getStackView()?.clearAll(),
    });

    this.registerEvent(
      this.app.vault.on("modify", (file: TAbstractFile) => {
        if (file instanceof TFile) this.getStackView()?.refreshNote(file.path);
      })
    );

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

    this.registerEvent(
      this.app.vault.on("delete", (file: TAbstractFile) => {
        this.getStackView()?.removeNote(file.path);
      })
    );
  }

  onunload(): void {
    this.app.workspace.detachLeavesOfType(VIEW_TYPE_ROAM_STACK);
  }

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
    await view.addNote(file);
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
    await view.addNote(destFile);
  }

  getWikiLinkAtPosition(line: string, ch: number): string | null {
    const start = line.lastIndexOf("[[", ch);
    if (start === -1) return null;
    const end = line.indexOf("]]", ch);
    if (end === -1 || end <= start) return null;
    const inside = line.substring(start + 2, end);
    if (!inside.trim()) return null;
    const pipeIndex = inside.indexOf("|");
    return (pipeIndex === -1 ? inside : inside.substring(0, pipeIndex)).trim();
  }
}
