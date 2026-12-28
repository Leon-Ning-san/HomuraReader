import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import { parse, compileScript } from '@vue/compiler-sfc';
import { transform } from 'esbuild';

const { window } = new JSDOM('<div id="app"></div>', { url: 'http://localhost/' });
const rafCallbacks = new Map();
let rafId = 0;

Object.assign(globalThis, {
  window,
  document: window.document,
  Element: window.Element,
  HTMLElement: window.HTMLElement,
  SVGElement: window.SVGElement,
  Node: window.Node,
  Range: window.Range,
  getComputedStyle: window.getComputedStyle.bind(window),
  requestAnimationFrame(cb) {
    const id = ++rafId;
    rafCallbacks.set(id, cb);
    return id;
  },
  cancelAnimationFrame(id) {
    rafCallbacks.delete(id);
  }
});

window.matchMedia = () => ({ matches: false });
globalThis.ResizeObserver = class {
  observe() {}
  disconnect() {}
};

function flushRaf() {
  const pending = [...rafCallbacks.entries()];
  rafCallbacks.clear();
  for (const [, cb] of pending) cb(performance.now());
}

const {
  clearReaderSelection,
  computeSelectionMenuPosition,
  copyTextToClipboard,
  getActiveReaderSelection,
  hasActiveReaderSelection,
  isNodeInsideContainer,
  isSelectableProseTarget,
  isTouchContextMenuEvent,
  normalizeSelectedText
} = await import('../src/services/readerSelection.ts');

const { buildEpubColumnLayoutCss } = await import('../src/services/epubColumns.ts');
const { buildEpubBaseCss } = await import('../src/services/epubCss.ts');

test('normalizeSelectedText 保留段落换行并清理零宽字符与首尾空白', () => {
  assert.equal(normalizeSelectedText('  \u200b第一句。\r\n第二句。\ufeff  '), '第一句。\n第二句。');
  assert.equal(normalizeSelectedText('   \u200b  '), '');
});

test('EPUB 多栏与基础样式表为 Shadow DOM 正文启用 user-select: text 且图片禁选', () => {
  const colCss = buildEpubColumnLayoutCss({ width: 540, height: 680, gap: 40, vertical: false, stride: 580 });
  assert.match(colCss, /:host\s*\{[^}]*user-select:\s*text/);
  assert.match(colCss, /-webkit-user-select:\s*text/);
  const baseCss = buildEpubBaseCss();
  assert.match(baseCss, /\.epub-doc\s*\{[^}]*user-select:\s*text/);
  assert.match(baseCss, /\.epub-doc\s+img,\s*\.epub-doc\s+svg\s*\{[^}]*user-select:\s*none/);
});

test('isSelectableProseTarget 准确区分小说正文与图片、链接、页码及控件', () => {
  const host = document.createElement('div');
  host.innerHTML = `
    <div class="reader-spread">
      <article class="reader-page">
        <div class="reader-page-flow epub-content md-reader-prose" data-chapter-index="0">
          <p id="p1">一段喜欢的<span id="s1">句子</span><a id="a1" href="#n1"><sup id="sup1">1</sup></a></p>
          <img id="img1" src="x.png" />
          <svg id="svg1"></svg>
        </div>
        <footer class="reader-page-folio"><span id="folio1">1</span></footer>
      </article>
      <div class="md-reader-footer"><button id="btn1">页码</button></div>
    </div>
  `;
  document.body.appendChild(host);
  try {
    const p1 = host.querySelector('#p1');
    const s1 = host.querySelector('#s1');
    const a1 = host.querySelector('#a1');
    const sup1 = host.querySelector('#sup1');
    const img1 = host.querySelector('#img1');
    const svg1 = host.querySelector('#svg1');
    const folio1 = host.querySelector('#folio1');
    const btn1 = host.querySelector('#btn1');
    const spread = host.querySelector('.reader-spread');

    assert.equal(isSelectableProseTarget(p1), true);
    assert.equal(isSelectableProseTarget(s1), true);
    assert.equal(isSelectableProseTarget(p1.firstChild), true);
    assert.equal(isSelectableProseTarget(a1), false);
    assert.equal(isSelectableProseTarget(sup1), false);
    assert.equal(isSelectableProseTarget(img1), false);
    assert.equal(isSelectableProseTarget(svg1), false);
    assert.equal(isSelectableProseTarget(folio1), false);
    assert.equal(isSelectableProseTarget(btn1), false);
    assert.equal(isSelectableProseTarget(spread), false);
  } finally {
    host.remove();
  }
});

test('isTouchContextMenuEvent 优先按 pointerType 与 sourceCapabilities 判断触屏长按', () => {
  const mk = (props) => Object.assign(new window.MouseEvent('contextmenu'), props);
  assert.equal(isTouchContextMenuEvent(mk({ pointerType: 'touch' }), 'mouse'), true);
  assert.equal(isTouchContextMenuEvent(mk({ pointerType: 'mouse' }), 'touch'), false);
  assert.equal(isTouchContextMenuEvent(mk({ sourceCapabilities: { firesTouchEvents: true } }), 'mouse'), true);
  assert.equal(isTouchContextMenuEvent(mk({ sourceCapabilities: { firesTouchEvents: false } }), 'touch'), false);
  assert.equal(isTouchContextMenuEvent(mk({}), 'touch'), true);
  assert.equal(isTouchContextMenuEvent(mk({}), 'mouse'), false);
});

test('computeSelectionMenuPosition 上方空间不足时自动翻转至下方并约束视口边界', () => {
  const above = computeSelectionMenuPosition(
    { left: 300, top: 200, right: 460, bottom: 224, width: 160, height: 24 },
    { width: 220, height: 44 },
    { width: 1024, height: 768 }
  );
  assert.equal(above.placement, 'above');
  assert.equal(above.left, 270);
  assert.equal(above.top, 146);

  const below = computeSelectionMenuPosition(
    { left: 2, top: 12, right: 42, bottom: 36, width: 40, height: 24 },
    { width: 220, height: 44 },
    { width: 400, height: 600 }
  );
  assert.equal(below.placement, 'below');
  assert.equal(below.left, 10);
  assert.equal(below.top, 46);
});

test('getActiveReaderSelection 与 clearReaderSelection 支持普通正文、范围隔离与 Shadow DOM', () => {
  const stage = document.createElement('div');
  const outside = document.createElement('div');
  outside.innerHTML = '<p id="out-p">外部文本</p>';
  stage.innerHTML = `
    <div class="reader-page-flow epub-content md-reader-prose" data-chapter-index="3">
      <p id="in-p">春风又绿江南岸，明月何时照我还。</p>
    </div>
    <div class="epub-shadow-host epub-column-host" data-chapter-index="5"></div>
  `;
  document.body.appendChild(stage);
  document.body.appendChild(outside);

  try {
    // 1. 普通正文选区
    const inText = stage.querySelector('#in-p').firstChild;
    const range = document.createRange();
    range.setStart(inText, 0);
    range.setEnd(inText, 7);
    range.getClientRects = () => [{ left: 80, top: 120, right: 240, bottom: 146, width: 160, height: 26 }];
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);

    const snap = getActiveReaderSelection(stage);
    assert.ok(snap);
    assert.equal(snap.text, '春风又绿江南岸');
    assert.equal(snap.chapterIndex, 3);
    assert.equal(snap.textPrefix, '春风又绿江南岸');
    assert.deepEqual(snap.rect, { left: 80, top: 120, right: 240, bottom: 146, width: 160, height: 26 });
    assert.equal(hasActiveReaderSelection(stage), true);

    // 2. 容器外部选区不会被误认为阅读器正文选区
    const outText = outside.querySelector('#out-p').firstChild;
    const outRange = document.createRange();
    outRange.setStart(outText, 0);
    outRange.setEnd(outText, 4);
    sel.removeAllRanges();
    sel.addRange(outRange);
    assert.equal(getActiveReaderSelection(stage), null);

    // 3. Shadow DOM 选区（Chromium shadowRoot.getSelection）
    sel.removeAllRanges();
    const shadowHost = stage.querySelector('.epub-column-host');
    const shadow = shadowHost.attachShadow({ mode: 'open' });
    shadow.innerHTML = '<div class="epub-doc" data-chapter-index="5"><p id="sp">银河落九天</p></div>';
    const spText = shadow.querySelector('#sp').firstChild;
    assert.equal(isNodeInsideContainer(spText, stage), true);

    let shadowCleared = false;
    const fakeShadowRange = {
      collapsed: false,
      startContainer: spText,
      endContainer: spText,
      toString: () => '银河落九天',
      getClientRects: () => [{ left: 100, top: 200, right: 200, bottom: 224, width: 100, height: 24 }]
    };
    shadow.getSelection = () => ({
      isCollapsed: shadowCleared,
      rangeCount: shadowCleared ? 0 : 1,
      toString: () => (shadowCleared ? '' : '银河落九天'),
      getRangeAt: () => fakeShadowRange,
      removeAllRanges: () => { shadowCleared = true; }
    });

    const shadowSnap = getActiveReaderSelection(stage);
    assert.ok(shadowSnap);
    assert.equal(shadowSnap.text, '银河落九天');
    assert.equal(shadowSnap.chapterIndex, 5);
    clearReaderSelection(stage);
    assert.equal(shadowCleared, true);
    assert.equal(getActiveReaderSelection(stage), null);
  } finally {
    stage.remove();
    outside.remove();
  }
});

test('copyTextToClipboard 优先调用 Clipboard API，受限时平滑回退到 execCommand', async () => {
  const prevClipboard = Object.getOwnPropertyDescriptor(globalThis.navigator, 'clipboard');
  const prevExec = document.execCommand;
  try {
    let copied = '';
    Object.defineProperty(globalThis.navigator, 'clipboard', {
      configurable: true,
      value: {
        async writeText(value) { copied = value; }
      }
    });
    assert.equal(await copyTextToClipboard('  喜欢的句子  '), true);
    assert.equal(copied, '喜欢的句子');

    // 回退路径
    Object.defineProperty(globalThis.navigator, 'clipboard', {
      configurable: true,
      value: {
        async writeText() { throw new Error('NotAllowedError'); }
      }
    });
    let fallbackText = '';
    document.execCommand = cmd => {
      assert.equal(cmd, 'copy');
      const area = document.querySelector('textarea[readonly]');
      assert.ok(area);
      fallbackText = area.value;
      return true;
    };
    assert.equal(await copyTextToClipboard('回退复制句子'), true);
    assert.equal(fallbackText, '回退复制句子');
    assert.equal(document.querySelector('textarea[readonly]'), null, '临时 textarea 应被移除');
  } finally {
    if (prevClipboard) Object.defineProperty(globalThis.navigator, 'clipboard', prevClipboard);
    else delete globalThis.navigator.clipboard;
    document.execCommand = prevExec;
  }
});

// ---- PaginatedView 小说选字与翻页手势集成测试 ----
const { createApp, reactive, shallowReactive, h, nextTick } = await import('vue');
const require = createRequire(import.meta.url);
const paginatedSource = await readFile(new URL('../src/components/PaginatedView.vue', import.meta.url), 'utf8');
const { descriptor } = parse(paginatedSource);
let compiled = compileScript(descriptor, { id: 'paginated-selection-test', inlineTemplate: true }).content;
compiled = compiled.replace(/from ["']vue["']/g, `from '${pathToFileURL(require.resolve('vue')).href}'`);
for (const [name, store] of [['Reader', 'reader'], ['Theme', 'theme'], ['Ui', 'ui'], ['Tts', 'tts']]) {
  compiled = compiled.replace(
    new RegExp(`import \\{ use${name}Store \\} from [^;]+;`),
    `const use${name}Store = () => globalThis.__selTest.${store};`
  );
}
compiled = compiled.replace(
  /import \{ useViewport \} from [^;]+;/,
  'const useViewport = () => ({ isCompact: computed(() => globalThis.__selTest.isCompact) });'
);
compiled = compiled.replace(
  "import NovelCard from './NovelCard.vue';",
  `const NovelCard = {
    props: ['page', 'activeSlot'],
    template: '<article class="reader-page"><div class="reader-page-flow epub-content md-reader-prose select-text" :data-chapter-index="page.chapterIndex"><p class="test-sentence">{{ page.html }}</p></div></article>'
  };`
);
compiled = compiled.replace("import ReaderFooter from './ReaderFooter.vue';", 'const ReaderFooter = { render: () => null };');
compiled = compiled.replace(
  "import TtsContextMenu from './TtsContextMenu.vue';",
  `const TtsContextMenu = {
    props: ['open', 'mode', 'dockBottom', 'x', 'y', 'canCopy', 'canStartTts'],
    emits: ['copy', 'start', 'close'],
    setup(props, { emit }) {
      return () => {
        globalThis.__selTest.menu = { ...props, emit };
        return null;
      };
    }
  };`
);
compiled = compiled.replace("import TtsHoverPreviewOverlay from './TtsHoverPreviewOverlay.vue';", 'const TtsHoverPreviewOverlay = { render: () => null };');
compiled = compiled.replace(/from '(\.\.\/[^']+\.ts)'/g, (_, path) => `from '${new URL('../src/components/' + path, import.meta.url).href}'`);
const { code } = await transform(compiled, { loader: 'ts', format: 'esm', target: 'esnext' });
const { default: PaginatedView } = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);

async function flush() {
  for (let i = 0; i < 8; i++) await nextTick();
}

async function mountPaginated(run, { isCompact = false, bookType = 'novel' } = {}) {
  rafCallbacks.clear();
  window.getSelection()?.removeAllRanges();
  let leftTurns = 0;
  let rightTurns = 0;
  let chromeToggles = 0;
  const reader = shallowReactive({
    currentBook: { id: 'novel-1', type: bookType, format: bookType === 'manga' ? 'cbz' : 'txt' },
    currentIndex: 0,
    activePages: [
      { pageNumber: 1, chapterIndex: 0, html: '这是一句想要选中的小说正文。' },
      { pageNumber: 2, chapterIndex: 0, html: '第二页的正文内容。' }
    ],
    activeBufferSlot: 0,
    activeTransitionAnims: [],
    renderToken: 0,
    layoutConfig: reactive({ direction: 'ltr', spread: 1, verticalText: false }),
    effectiveDouble: false,
    openingBook: false,
    touchProgress() {},
    handleViewportChange() {},
    isNavigationInverted() { return false; },
    isAtPagedBoundary(forward) { return forward ? this.currentIndex >= this.activePages.length - 1 : this.currentIndex <= 0; },
    getStepSizeForNext() { return 1; },
    getStepSizeForPrev() { return 1; },
    getSpreadPair(index) { return [this.activePages[index]]; },
    onLeftButtonClick() { leftTurns++; },
    onRightButtonClick() { rightTurns++; }
  });
  const theme = reactive({ transitionStyle: 'slide' });
  const ui = reactive({
    readerDrawerOpen: false,
    readerChromeVisible: false,
    imagePreview: null,
    footnotePreview: null,
    toggleChrome() {
      chromeToggles++;
      this.readerChromeVisible = !this.readerChromeVisible;
    },
    hideChrome() { this.readerChromeVisible = false; }
  });
  const tts = reactive({
    isActive: false,
    bookId: '',
    chapterIndex: -1,
    currentText: '',
    followPaused: false,
    settings: { preferRubyText: false },
    setFollowPaused() {},
    startFromTextPrefix() {}
  });
  const state = {
    reader,
    theme,
    ui,
    tts,
    isCompact,
    menu: null,
    get leftTurns() { return leftTurns; },
    get rightTurns() { return rightTurns; },
    get chromeToggles() { return chromeToggles; }
  };
  globalThis.__selTest = state;

  const app = createApp({ render: () => h(PaginatedView) });
  app.mount('#app');
  await flush();

  const gesture = document.querySelector('.reader-gesture-layer');
  const stage = document.querySelector('[data-reader-stage]');
  gesture.getBoundingClientRect = () => ({ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 });
  stage.getBoundingClientRect = () => ({ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 });

  try {
    await run({ state, gesture, stage });
  } finally {
    window.getSelection()?.removeAllRanges();
    app.unmount();
    delete globalThis.__selTest;
  }
}

test('PaginatedView 小说模式手势层包裹舞台且不阻止正文选字，漫画模式仍保持全层禁选', async () => {
  await mountPaginated(async ({ gesture, stage }) => {
    assert.equal(gesture.contains(stage), true, '手势层应包裹舞台以允许事件直接命中正文');
    assert.equal(gesture.classList.contains('select-none'), false, '小说模式下手势层不应加 select-none');
    assert.equal(stage.classList.contains('select-none'), false, '小说模式下舞台不应加 select-none');
  }, { bookType: 'novel' });

  await mountPaginated(async ({ gesture, stage }) => {
    assert.equal(gesture.classList.contains('select-none'), true, '漫画模式下手势层应保持 select-none');
    assert.equal(stage.classList.contains('select-none'), true, '漫画模式下舞台应保持 select-none');
  }, { bookType: 'manga' });
});

test('PaginatedView 鼠标在正文划词不触发翻页、弹出复制条，点击清除选区也不误翻页', () => mountPaginated(async ({ state }) => {
  const p = document.querySelector('.test-sentence');
  const makePointer = (type, x, y, pointerType = 'mouse') => {
    const event = new window.MouseEvent(type, { clientX: x, clientY: y, button: 0, detail: 1, bubbles: true, cancelable: true });
    Object.defineProperties(event, { pointerType: { value: pointerType }, pointerId: { value: 1 }, isPrimary: { value: true } });
    return event;
  };

  // 1. 鼠标在正文按下并横向拖动划词 -> 不阻止默认行为，也不翻页
  const down = makePointer('pointerdown', 160, 200, 'mouse');
  p.dispatchEvent(down);
  assert.equal(down.defaultPrevented, false, '正文鼠标按下不应 preventDefault');
  p.dispatchEvent(makePointer('pointermove', 340, 200, 'mouse'));

  // 模拟浏览器完成选区
  const range = document.createRange();
  range.setStart(p.firstChild, 0);
  range.setEnd(p.firstChild, 8);
  range.getClientRects = () => [{ left: 160, top: 190, right: 340, bottom: 214, width: 180, height: 24 }];
  window.getSelection().removeAllRanges();
  window.getSelection().addRange(range);

  p.dispatchEvent(makePointer('pointerup', 340, 200, 'mouse'));
  await flush();
  assert.equal(state.leftTurns, 0);
  assert.equal(state.rightTurns, 0);
  assert.equal(state.menu?.open, true);
  assert.equal(state.menu?.mode, 'selection');
  assert.equal(state.menu?.canCopy, true);

  // 2. 存在选区时右键菜单同时提供复制文本
  const ctx = new window.MouseEvent('contextmenu', { clientX: 220, clientY: 200, bubbles: true, cancelable: true });
  Object.defineProperty(ctx, 'pointerType', { value: 'mouse' });
  p.dispatchEvent(ctx);
  await flush();
  assert.equal(ctx.defaultPrevented, true, '桌面端右键应打开应用内菜单');
  assert.equal(state.menu?.mode, 'context');
  assert.equal(state.menu?.canCopy, true);

  // 3. 存在选区时轻点右侧翻页热区：应仅清除选区而不误翻页
  const tapDown = makePointer('pointerdown', 760, 300, 'touch');
  p.dispatchEvent(tapDown);
  const tapUp = makePointer('pointerup', 760, 300, 'touch');
  p.dispatchEvent(tapUp);
  await flush();
  assert.equal(state.rightTurns, 0, '选区存在时点击不应误翻页');
  assert.equal(window.getSelection().isCollapsed, true, '轻点后应清空选区');

  // 4. 清空选区后再次轻点右侧热区 -> 正常翻页
  p.dispatchEvent(makePointer('pointerdown', 760, 300, 'touch'));
  p.dispatchEvent(makePointer('pointerup', 760, 300, 'touch'));
  await flush();
  assert.equal(state.rightTurns, 1, '无选区时轻点右侧应正常翻页');
}));

test('PaginatedView 触屏长按 contextmenu 放行原生选字且弹出底部停靠操作条', () => mountPaginated(async ({ state }) => {
  const p = document.querySelector('.test-sentence');
  const down = new window.MouseEvent('pointerdown', { clientX: 200, clientY: 200, bubbles: true, cancelable: true });
  Object.defineProperties(down, { pointerType: { value: 'touch' }, pointerId: { value: 2 }, isPrimary: { value: true } });
  p.dispatchEvent(down);

  const range = document.createRange();
  range.setStart(p.firstChild, 2);
  range.setEnd(p.firstChild, 10);
  range.getClientRects = () => [{ left: 180, top: 190, right: 320, bottom: 214, width: 140, height: 24 }];
  window.getSelection().removeAllRanges();
  window.getSelection().addRange(range);

  const touchCtx = new window.MouseEvent('contextmenu', { clientX: 200, clientY: 200, bubbles: true, cancelable: true });
  Object.defineProperty(touchCtx, 'pointerType', { value: 'touch' });
  p.dispatchEvent(touchCtx);
  flushRaf();
  await flush();

  assert.equal(touchCtx.defaultPrevented, false, '触屏长按不得 preventDefault，确保安卓系统选字手柄与复制栏正常弹出');
  assert.equal(state.menu?.open, true);
  assert.equal(state.menu?.mode, 'selection');
  assert.equal(state.menu?.dockBottom, true, '触屏选字操作条应停靠底部以避免遮挡系统菜单');
  assert.equal(state.menu?.canCopy, true);
}, { isCompact: true }));

test('PaginatedView 触屏横滑时子节点冒泡的 lostpointercapture 不会中断翻页手势', () => mountPaginated(async ({ state, gesture }) => {
  const p = document.querySelector('.test-sentence');
  gesture.setPointerCapture = () => {};
  gesture.hasPointerCapture = () => false;
  gesture.releasePointerCapture = () => {};

  const mk = (type, x, y) => {
    const ev = new window.MouseEvent(type, { clientX: x, clientY: y, bubbles: true, cancelable: true });
    Object.defineProperties(ev, { pointerType: { value: 'touch' }, pointerId: { value: 5 }, isPrimary: { value: true } });
    return ev;
  };

  p.dispatchEvent(mk('pointerdown', 340, 300));
  p.dispatchEvent(mk('pointermove', 280, 300));
  // 模拟触屏隐式捕获从 <p> 转移到 gestureEl 时在 <p> 上冒泡的 lostpointercapture
  p.dispatchEvent(mk('lostpointercapture', 280, 300));
  p.dispatchEvent(mk('pointermove', 120, 300));
  p.dispatchEvent(mk('pointerup', 120, 300));
  await flush();

  assert.equal(state.rightTurns, 1, '子节点冒泡的 lostpointercapture 不应取消正在进行的翻页滑动');
}, { isCompact: true }));
