/* ============================================================================
   HOMURA · 小说阅读选区解析、剪贴板复制与浮层定位工具
   ----------------------------------------------------------------------------
   面向 PaginatedView / WebtoonView / EPUB Shadow DOM 的纯 DOM 辅助：
   - 统一读取普通文档与 open ShadowRoot 内的活跃文本选区；
   - 区分可选正文与图片、链接、翻页控件及页眉页脚；
   - 提供安全剪贴板写入（Clipboard API + WebView textarea 回退）与浮层定位。
   ========================================================================== */

import { normalizeReadableText } from './ttsText.ts';

export interface SelectionRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface ReaderSelectionSnapshot {
  text: string;
  rect: SelectionRect | null;
  chapterIndex: number | null;
  textPrefix: string;
}

const NON_PROSE_TARGET_SELECTOR = [
  'img',
  'svg',
  'video',
  'audio',
  'canvas',
  'a[href]',
  'button',
  'input',
  'textarea',
  'select',
  '[role="button"]',
  '[role="menu"]',
  '[role="toolbar"]',
  '[role="dialog"]',
  '.reader-page-folio',
  '.reader-running-header',
  '.md-reader-footer',
  '.reader-page-arrow',
  '.tts-context-menu',
  '.tts-context-layer'
].join(', ');

const PROSE_CONTAINER_SELECTOR = [
  '.reader-page-flow',
  '.md-reader-prose',
  '.epub-content',
  '.epub-doc',
  '.epub-column-host',
  '.epub-scroll-host'
].join(', ');

const ZERO_WIDTH_RE = /[\u200b-\u200d\u2060\ufeff]/g;

type ShadowWithSelection = ShadowRoot & {
  getSelection?: () => Selection | null;
};

type SelectionWithComposed = Selection & {
  getComposedRanges?: (...args: unknown[]) => StaticRange[];
};

type TouchAwareMouseEvent = MouseEvent & {
  pointerType?: string;
  sourceCapabilities?: { firesTouchEvents?: boolean } | null;
};

export function normalizeSelectedText(raw: string): string {
  return String(raw || '')
    .replace(ZERO_WIDTH_RE, '')
    .replace(/\r\n?/g, '\n')
    .trim();
}

export function collectShadowRoots(container: ParentNode | null | undefined): ShadowRoot[] {
  if (!container || typeof container.querySelectorAll !== 'function') return [];
  const roots: ShadowRoot[] = [];
  for (const host of Array.from(container.querySelectorAll<HTMLElement>('.epub-shadow-host, .epub-column-host'))) {
    if (host.shadowRoot) roots.push(host.shadowRoot);
  }
  return roots;
}

function getElementFromNode(node: Node | null | undefined): Element | null {
  if (!node) return null;
  if (node.nodeType === 1) return node as Element;
  return node.parentElement ?? null;
}

export function isNodeInsideContainer(node: Node | null | undefined, container: ParentNode | null | undefined): boolean {
  if (!node || !container) return false;
  let current: Node | null = node;
  let depth = 0;
  while (current && depth < 12) {
    depth++;
    if (current === container) return true;
    if ('contains' in container && typeof container.contains === 'function') {
      try {
        if (container.contains(current)) return true;
      } catch {
        // 跨根节点 contains 可能异常，继续沿 Shadow host 上溯
      }
    }
    const root: Node | null = typeof current.getRootNode === 'function' ? current.getRootNode() : null;
    if (root && root !== current && 'host' in root && (root as ShadowRoot).host) {
      current = (root as ShadowRoot).host;
      continue;
    }
    break;
  }
  return false;
}

function resolveChapterIndexFromNode(node: Node | null | undefined): number | null {
  let current: Node | null = node ?? null;
  let depth = 0;
  while (current && depth < 12) {
    depth++;
    const el = getElementFromNode(current);
    const holder = el?.closest?.('[data-chapter-index]') ?? null;
    if (holder) {
      const parsed = Number(holder.getAttribute('data-chapter-index'));
      if (Number.isInteger(parsed) && parsed >= 0) return parsed;
    }
    const root: Node | null = typeof current.getRootNode === 'function' ? current.getRootNode() : null;
    if (root && root !== current && 'host' in root && (root as ShadowRoot).host) {
      current = (root as ShadowRoot).host;
      continue;
    }
    break;
  }
  return null;
}

function unionRects(rawRects: ArrayLike<DOMRect | SelectionRect> | null | undefined): SelectionRect | null {
  if (!rawRects || rawRects.length === 0) return null;
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (let i = 0; i < rawRects.length; i++) {
    const r = rawRects[i];
    if (!r) continue;
    const width = Number(r.width) || Math.max(0, Number(r.right) - Number(r.left));
    const height = Number(r.height) || Math.max(0, Number(r.bottom) - Number(r.top));
    if (width <= 0.5 && height <= 0.5) continue;
    if (r.left < left) left = r.left;
    if (r.top < top) top = r.top;
    if (r.right > right) right = r.right;
    if (r.bottom > bottom) bottom = r.bottom;
  }
  if (!Number.isFinite(left) || !Number.isFinite(top) || right <= left || bottom <= top) return null;
  return {
    left,
    top,
    right,
    bottom,
    width: right - left,
    height: bottom - top
  };
}

function measureRangeRect(range: Range): SelectionRect | null {
  try {
    const clientRects = typeof range.getClientRects === 'function' ? range.getClientRects() : null;
    const merged = unionRects(clientRects);
    if (merged) return merged;
    if (typeof range.getBoundingClientRect === 'function') {
      const box = range.getBoundingClientRect();
      return unionRects([box]);
    }
  } catch {
    return null;
  }
  return null;
}

function buildTextPrefix(text: string): string {
  const normalized = normalizeReadableText(text);
  return normalized.length > 48 ? normalized.slice(0, 48) : normalized;
}

function snapshotFromRange(range: Range, container: ParentNode, rawText?: string): ReaderSelectionSnapshot | null {
  if (range.collapsed) return null;
  const startInside = isNodeInsideContainer(range.startContainer, container);
  const endInside = isNodeInsideContainer(range.endContainer, container);
  if (!startInside && !endInside) return null;
  const text = normalizeSelectedText(rawText && rawText.trim() ? rawText : range.toString());
  if (!text) return null;
  const rect = measureRangeRect(range);
  const chapterIndex = resolveChapterIndexFromNode(range.startContainer)
    ?? resolveChapterIndexFromNode(range.endContainer);
  return {
    text,
    rect,
    chapterIndex,
    textPrefix: buildTextPrefix(text)
  };
}

function tryReadComposedShadowSelection(
  sel: SelectionWithComposed,
  container: ParentNode,
  shadowRoots: ShadowRoot[]
): ReaderSelectionSnapshot | null {
  if (!shadowRoots.length || typeof sel.getComposedRanges !== 'function') return null;
  let staticRanges: StaticRange[] = [];
  try {
    staticRanges = sel.getComposedRanges({ shadowRoots });
  } catch {
    try {
      staticRanges = sel.getComposedRanges(...shadowRoots);
    } catch {
      return null;
    }
  }
  const sr = staticRanges?.[0];
  if (!sr || sr.collapsed) return null;
  const doc = sr.startContainer?.ownerDocument || (typeof document !== 'undefined' ? document : null);
  if (!doc || typeof doc.createRange !== 'function') return null;
  try {
    const range = doc.createRange();
    range.setStart(sr.startContainer, sr.startOffset);
    range.setEnd(sr.endContainer, sr.endOffset);
    return snapshotFromRange(range, container);
  } catch {
    return null;
  }
}

export function getActiveReaderSelection(container: ParentNode | null | undefined): ReaderSelectionSnapshot | null {
  if (!container) return null;
  const shadowRoots = collectShadowRoots(container);

  // 1. 优先读取 Chromium / Android WebView 的 ShadowRoot.getSelection()
  for (const shadow of shadowRoots) {
    const shadowSel = (shadow as ShadowWithSelection).getSelection?.();
    if (!shadowSel || shadowSel.isCollapsed || shadowSel.rangeCount === 0) continue;
    try {
      const range = shadowSel.getRangeAt(0);
      const snap = snapshotFromRange(range, container, shadowSel.toString());
      if (snap) return snap;
    } catch {
      // 忽略失效选区
    }
  }

  // 2. 读取文档级 Selection（支持普通正文与 WebKit getComposedRanges）
  const winSel = typeof window !== 'undefined' ? (window.getSelection?.() as SelectionWithComposed | null) : null;
  if (!winSel) return null;

  if (shadowRoots.length > 0) {
    const composed = tryReadComposedShadowSelection(winSel, container, shadowRoots);
    if (composed) return composed;
  }

  if (winSel.isCollapsed || winSel.rangeCount === 0) return null;
  try {
    const range = winSel.getRangeAt(0);
    return snapshotFromRange(range, container, winSel.toString());
  } catch {
    return null;
  }
}

export function hasActiveReaderSelection(container: ParentNode | null | undefined): boolean {
  return getActiveReaderSelection(container) !== null;
}

export function clearReaderSelection(container?: ParentNode | null): void {
  try {
    const winSel = typeof window !== 'undefined' ? window.getSelection?.() : null;
    if (winSel && (!winSel.isCollapsed || winSel.rangeCount > 0)) {
      winSel.removeAllRanges?.();
    }
  } catch {
    // 忽略清理异常
  }
  for (const shadow of collectShadowRoots(container)) {
    try {
      const shadowSel = (shadow as ShadowWithSelection).getSelection?.();
      if (shadowSel && (!shadowSel.isCollapsed || shadowSel.rangeCount > 0)) {
        shadowSel.removeAllRanges?.();
      }
    } catch {
      // 忽略清理异常
    }
  }
}

/**
 * 判断指针落点是否位于可选小说正文中（排除图片、链接、交互控件与页眉页脚）。
 */
export function isSelectableProseTarget(target: EventTarget | null, path?: EventTarget[]): boolean {
  const nodes: EventTarget[] = Array.isArray(path) && path.length > 0
    ? path
    : (target ? [target] : []);

  let sawProse = false;
  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue;
    const el = getElementFromNode(node as Node);
    if (!el || typeof el.matches !== 'function') continue;
    if (el.matches(NON_PROSE_TARGET_SELECTOR) || el.closest?.(NON_PROSE_TARGET_SELECTOR)) {
      return false;
    }
    if (el.matches(PROSE_CONTAINER_SELECTOR) || el.closest?.(PROSE_CONTAINER_SELECTOR)) {
      sawProse = true;
      break;
    }
  }
  return sawProse;
}

/**
 * 判断 contextmenu 事件是否由触屏长按触发。
 * 触屏长按时放行原生菜单与系统选字手柄，避免拦截安卓 WebView 复制功能。
 */
export function isTouchContextMenuEvent(event: MouseEvent, lastPointerType: string | null): boolean {
  const e = event as TouchAwareMouseEvent;
  if (e.pointerType === 'touch') return true;
  if (e.pointerType === 'mouse') return false;
  if (e.sourceCapabilities?.firesTouchEvents === true) return true;
  if (e.sourceCapabilities?.firesTouchEvents === false) return false;
  return lastPointerType === 'touch';
}

export function computeSelectionMenuPosition(
  rect: SelectionRect,
  menuSize: { width: number; height: number },
  viewport: { width: number; height: number },
  margin = 10
): { left: number; top: number; placement: 'above' | 'below' } {
  const vw = Math.max(1, viewport.width);
  const vh = Math.max(1, viewport.height);
  const mw = Math.max(1, menuSize.width);
  const mh = Math.max(1, menuSize.height);
  const gap = 10;

  const centerX = (rect.left + rect.right) / 2;
  const maxLeft = Math.max(margin, vw - mw - margin);
  const left = Math.max(margin, Math.min(maxLeft, Math.round(centerX - mw / 2)));

  const aboveTop = Math.round(rect.top - mh - gap);
  const belowTop = Math.round(rect.bottom + gap);

  if (aboveTop >= margin) {
    return { left, top: aboveTop, placement: 'above' };
  }
  if (belowTop + mh <= vh - margin) {
    return { left, top: belowTop, placement: 'below' };
  }
  const clampedTop = Math.max(margin, Math.min(Math.max(margin, vh - mh - margin), aboveTop));
  return { left, top: clampedTop, placement: 'above' };
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  const value = normalizeSelectedText(text);
  if (!value) return false;
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {
    // 浏览器权限限制或非 HTTPS WebView 场景回退到 execCommand
  }

  if (typeof document === 'undefined' || !document.body) return false;
  try {
    const area = document.createElement('textarea');
    area.value = value;
    area.setAttribute('readonly', '');
    area.setAttribute('aria-hidden', 'true');
    area.style.position = 'fixed';
    area.style.top = '0';
    area.style.left = '-9999px';
    area.style.opacity = '0';
    area.style.pointerEvents = 'none';
    document.body.appendChild(area);
    area.focus({ preventScroll: true });
    area.select();
    area.setSelectionRange?.(0, value.length);
    const copied = typeof document.execCommand === 'function' ? document.execCommand('copy') : false;
    area.remove();
    return Boolean(copied);
  } catch {
    return false;
  }
}
