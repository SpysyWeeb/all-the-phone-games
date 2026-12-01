export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/**
 * Renders the small subset of Markdown used in release notes (headings,
 * bullets, paragraphs) as plain DOM nodes. Text is never treated as HTML.
 */
export function renderNotes(markdown: string): HTMLElement {
  const box = el("div", "notes");
  let list: HTMLUListElement | null = null;
  for (const raw of markdown.split("\n")) {
    const line = raw.trim();
    if (line === "") {
      list = null;
      continue;
    }
    const plain = (text: string) => text.replace(/\*\*|`/g, "");
    const bullet = /^[-*]\s+(.*)$/.exec(line);
    if (bullet) {
      if (!list) {
        list = el("ul", "notes-list");
        box.append(list);
      }
      list.append(el("li", "", plain(bullet[1]!)));
      continue;
    }
    list = null;
    const heading = /^#+\s+(.*)$/.exec(line);
    box.append(heading ? el("h4", "notes-heading", plain(heading[1]!)) : el("p", "", plain(line)));
  }
  return box;
}
