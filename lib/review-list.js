(function initReviewList(root, factory) {
  const api = factory();
  root.InboxFoundry = { ...(root.InboxFoundry || {}), reviewList: api };
})(globalThis, function createReviewList() {
  "use strict";

  const RENDER_STEP = 100;

  /**
   * A selectable list built so nothing gets missed. Everything can be searched, filtered, and ticked or
   * unticked in bulk, including rows not drawn yet. Long lists draw more as you scroll, with no button to press.
   * Keyboard: Up/Down move, Home/End jump, Space ticks, Shift+Space ticks a range, Ctrl/Cmd+A ticks all shown.
   */
  class ReviewList {
    constructor(config) {
      Object.assign(this, config);
      this.items = [];
      this.visible = [];
      this.drawn = 0;
      this.anchor = null;
      this.undoState = null;
      this.searchEl.addEventListener("input", () => this.refresh());
      this.filterEl.addEventListener("change", () => this.refresh());
      this.sortEl.addEventListener("change", () => this.refresh());
      this.tickShownEl.addEventListener("click", () => this.setShown(true));
      this.untickShownEl.addEventListener("click", () => this.setShown(false));
      this.undoEl.addEventListener("click", () => this.undo());
      this.showOmittedEl.addEventListener("click", () => {
        this.searchEl.value = "";
        this.filterEl.value = "omitted";
        this.refresh();
        this.listEl.querySelector("input")?.focus();
      });
      this.listEl.addEventListener("scroll", () => this.drawMoreIfNeeded());
      this.listEl.addEventListener("keydown", (event) => this.onKey(event));
    }

    setItems(items) {
      this.items = items;
      this.undoState = null;
      this.refresh();
    }

    refresh() {
      const text = this.searchEl.value.trim().toLocaleLowerCase();
      const filter = this.filters[this.filterEl.value] || (() => true);
      const rows = this.items.filter(
        (item) =>
          filter(item) &&
          (!text || this.searchText(item).toLocaleLowerCase().includes(text)),
      );
      const sorter = this.sorts[this.sortEl.value];
      this.visible = sorter ? [...rows].sort(sorter) : rows;
      this.anchor = null;
      this.listEl.replaceChildren();
      this.drawn = 0;
      this.drawNext();
      this.listEl.scrollTop = 0;
      if (!this.visible.length) {
        const empty = document.createElement("p");
        empty.className = "micro";
        empty.textContent = this.items.length
          ? 'Nothing here matches. Clear the search or choose "All".'
          : this.emptyText;
        this.listEl.append(empty);
      }
      this.updateCounts();
    }

    drawNext() {
      const next = this.visible.slice(this.drawn, this.drawn + RENDER_STEP);
      for (const [offset, item] of next.entries())
        this.listEl.append(this.buildRow(item, this.drawn + offset));
      this.drawn += next.length;
    }

    drawMoreIfNeeded() {
      const { scrollTop, clientHeight, scrollHeight } = this.listEl;
      if (
        this.drawn < this.visible.length &&
        scrollTop + clientHeight > scrollHeight - 300
      )
        this.drawNext();
    }

    buildRow(item, position) {
      const row = this.renderRow(item);
      const input = document.createElement("input");
      input.type = "checkbox";
      input.dataset.position = String(position);
      input.disabled = !this.isChoosable(item);
      input.checked = this.isSelected(item);
      input.tabIndex = position === 0 ? 0 : -1;
      input.addEventListener("click", (event) =>
        this.onToggle(event, item, position, input),
      );
      row.prepend(input);
      return row;
    }

    onToggle(event, item, position, input) {
      const value = input.checked;
      if (event.shiftKey && this.anchor !== null) {
        const [from, to] = [
          Math.min(this.anchor, position),
          Math.max(this.anchor, position),
        ];
        this.applyTo(this.visible.slice(from, to + 1), value);
      } else {
        this.applyTo([item], value);
      }
      this.anchor = position;
    }

    setShown(value) {
      this.applyTo(this.visible, value);
    }

    /** Remembers the last change, so a slip with a bulk action can be undone. */
    applyTo(items, value) {
      const changed = items.filter(
        (item) => this.isChoosable(item) && this.isSelected(item) !== value,
      );
      if (!changed.length) {
        this.updateCounts();
        return;
      }
      this.undoState = { items: changed, value: !value };
      this.commit(changed, value);
    }

    undo() {
      if (!this.undoState) return;
      const { items, value } = this.undoState;
      this.undoState = null;
      this.commit(items, value);
    }

    commit(items, value) {
      for (const item of items) this.setSelected(item, value);
      const ids = new Set(items.map((item) => item.id));
      Promise.resolve(this.persist(ids, value)).catch(this.onError);
      for (const input of this.listEl.querySelectorAll(
        'input[type="checkbox"]',
      )) {
        const item = this.visible[Number(input.dataset.position)];
        if (item && ids.has(item.id)) {
          input.checked = value;
          input.closest(".file-row")?.classList.toggle("is-omitted", !value);
        }
      }
      this.updateCounts();
      this.onChange?.();
    }

    updateCounts() {
      const choosable = this.items.filter((item) => this.isChoosable(item));
      const selected = choosable.filter((item) => this.isSelected(item)).length;
      const omitted = choosable.length - selected;
      this.countEl.textContent = `${selected} of ${choosable.length} selected`;
      this.showOmittedEl.hidden = !omitted;
      this.showOmittedEl.textContent = `Show ${omitted} not selected`;
      this.undoEl.hidden = !this.undoState;
      const scope =
        this.visible.length === this.items.length
          ? "all"
          : `all ${this.visible.length} shown`;
      this.tickShownEl.textContent = `Tick ${scope}`;
      this.untickShownEl.textContent = `Untick ${scope}`;
    }

    focusRow(position) {
      const target = Math.max(0, Math.min(this.visible.length - 1, position));
      while (this.drawn <= target) this.drawNext();
      const inputs = [
        ...this.listEl.querySelectorAll('input[type="checkbox"]'),
      ];
      inputs.forEach((input) => {
        input.tabIndex = -1;
      });
      const input = inputs[target];
      if (!input) return;
      input.tabIndex = 0;
      input.focus();
      input.scrollIntoView({ block: "nearest" });
    }

    onKey(event) {
      if (event.target.type !== "checkbox") return;
      const position = Number(event.target.dataset.position);
      const moves = {
        ArrowDown: position + 1,
        ArrowUp: position - 1,
        Home: 0,
        End: this.visible.length - 1,
        PageDown: position + 10,
        PageUp: position - 10,
      };
      if (event.key in moves) {
        event.preventDefault();
        this.focusRow(moves[event.key]);
      } else if (
        (event.ctrlKey || event.metaKey) &&
        event.key.toLowerCase() === "a"
      ) {
        event.preventDefault();
        this.setShown(true);
      }
    }
  }

  return { ReviewList };
});
