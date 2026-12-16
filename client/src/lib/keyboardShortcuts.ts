export type DpadGridDirection = 'up' | 'down' | 'left' | 'right';

export interface SearchShortcutEventLike {
  key: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  target: unknown;
}

const EDITABLE_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT']);

export function isEditableTarget(target: unknown): boolean {
  if (!target || typeof target !== 'object') {
    return false;
  }

  const candidate = target as {
    tagName?: unknown;
    isContentEditable?: unknown;
    closest?: unknown;
  };

  if (
    typeof candidate.tagName === 'string' &&
    EDITABLE_TAGS.has(candidate.tagName.toUpperCase())
  ) {
    return true;
  }

  if (candidate.isContentEditable === true) {
    return true;
  }

  if (typeof candidate.closest === 'function') {
    return Boolean(
      (candidate.closest as (selector: string) => unknown)(
        '[contenteditable="true"], [contenteditable=""]'
      )
    );
  }

  return false;
}

export function isSearchShortcutEvent(event: SearchShortcutEventLike): boolean {
  if (isEditableTarget(event.target) || Boolean(event.altKey)) {
    return false;
  }

  const lower = event.key.toLowerCase();
  if (lower === 'k' && (Boolean(event.metaKey) || Boolean(event.ctrlKey))) {
    return true;
  }

  if (event.key === '/' && !event.metaKey && !event.ctrlKey) {
    return true;
  }

  return false;
}

export function computeNextDpadFocusIndex(
  rowLengths: number[],
  currentRow: number,
  currentCol: number,
  dir: DpadGridDirection
): { row: number; col: number } | null {
  if (rowLengths.length === 0 || rowLengths.every((len) => len <= 0)) {
    return null;
  }

  let r = Math.max(0, Math.min(rowLengths.length - 1, currentRow));
  if (rowLengths[r] <= 0) {
    r = rowLengths.findIndex((len) => len > 0);
    if (r < 0) return null;
  }

  const c = Math.max(0, Math.min(rowLengths[r] - 1, currentCol));

  if (dir === 'left') {
    return { row: r, col: Math.max(0, c - 1) };
  }

  if (dir === 'right') {
    return { row: r, col: Math.min(rowLengths[r] - 1, c + 1) };
  }

  if (dir === 'down') {
    let targetR = r;
    for (let i = r + 1; i < rowLengths.length; i += 1) {
      if (rowLengths[i] > 0) {
        targetR = i;
        break;
      }
    }
    return { row: targetR, col: Math.min(rowLengths[targetR] - 1, c) };
  }

  let targetR = r;
  for (let i = r - 1; i >= 0; i -= 1) {
    if (rowLengths[i] > 0) {
      targetR = i;
      break;
    }
  }
  return { row: targetR, col: Math.min(rowLengths[targetR] - 1, c) };
}

export interface DpadKeyEventLike {
  key: string;
  defaultPrevented?: boolean;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  target: unknown;
  activeElement?: unknown;
  hasOpenMenu?: boolean;
  hasOpenDialog?: boolean;
  isPlayerOpen?: boolean;
  hasHomeGrid?: boolean;
}

const DPAD_ARROW_KEYS = new Set([
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'ArrowDown',
]);

export function shouldIgnoreDpadKeyEvent(event: DpadKeyEventLike): boolean {
  if (event.defaultPrevented) {
    return true;
  }

  if (
    isEditableTarget(event.target) ||
    isEditableTarget(event.activeElement)
  ) {
    return true;
  }

  if (DPAD_ARROW_KEYS.has(event.key)) {
    if (event.hasHomeGrid === false) {
      return true;
    }
    if (event.metaKey || event.ctrlKey || event.altKey) {
      return true;
    }
    return Boolean(
      event.hasOpenMenu || event.hasOpenDialog || event.isPlayerOpen
    );
  }

  if (event.key === 'Escape') {
    if (event.metaKey || event.ctrlKey || event.altKey) {
      return true;
    }
    if (event.hasOpenMenu) {
      return true;
    }
    if (event.hasOpenDialog && !event.isPlayerOpen) {
      return true;
    }
    return false;
  }

  return true;
}
