<template>
  <Teleport to="body">
    <template v-if="open && hasAnyAction">
      <div
        v-if="mode === 'context'"
        class="tts-context-layer"
        @pointerdown.stop="close"
        @contextmenu.prevent="close"
      >
        <div
          class="tts-context-menu"
          :style="contextMenuStyle"
          role="menu"
          :aria-label="canCopy ? t('文本操作') : t('听书操作')"
          @pointerdown.stop
        >
          <button
            v-if="canCopy"
            type="button"
            class="tts-context-item"
            role="menuitem"
            @pointerdown.prevent.stop
            @click.stop="emit('copy')"
          >
            <MdIcon name="content_copy" :size="18" />
            <span>{{ t('复制文本') }}</span>
          </button>
          <button
            v-if="canStartTts"
            type="button"
            class="tts-context-item"
            role="menuitem"
            @pointerdown.prevent.stop
            @click.stop="emit('start')"
          >
            <MdIcon name="record_voice_over" :size="18" />
            <span>{{ t('从此处朗读') }}</span>
          </button>
        </div>
      </div>

      <div
        v-else
        data-reader-selection-toolbar
        class="tts-context-menu is-selection-bar"
        :class="{ 'is-docked-bottom': dockBottom }"
        :style="selectionBarStyle"
        role="toolbar"
        :aria-label="t('文本操作')"
        @pointerdown.stop
        @touchstart.stop
        @contextmenu.prevent.stop
      >
        <button
          v-if="canCopy"
          type="button"
          class="tts-context-item is-pill-item"
          @pointerdown.prevent.stop
          @click.stop="emit('copy')"
        >
          <MdIcon name="content_copy" :size="18" />
          <span>{{ t('复制文本') }}</span>
        </button>
        <button
          v-if="canStartTts"
          type="button"
          class="tts-context-item is-pill-item"
          @pointerdown.prevent.stop
          @click.stop="emit('start')"
        >
          <MdIcon name="record_voice_over" :size="18" />
          <span>{{ t('从此处朗读') }}</span>
        </button>
      </div>
    </template>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, watch } from 'vue';
import MdIcon from './MdIcon.vue';
import { useI18n } from '../composables/useI18n.ts';

const props = withDefaults(defineProps<{
  open: boolean;
  x: number;
  y: number;
  mode?: 'context' | 'selection';
  dockBottom?: boolean;
  canCopy?: boolean;
  canStartTts?: boolean;
}>(), {
  mode: 'context',
  dockBottom: false,
  canCopy: false,
  canStartTts: true
});

const emit = defineEmits<{
  copy: [];
  start: [];
  close: [];
}>();

const { t } = useI18n();

const actionCount = computed(() => (props.canCopy ? 1 : 0) + (props.canStartTts ? 1 : 0));
const hasAnyAction = computed(() => actionCount.value > 0);

const contextMenuStyle = computed(() => {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1024;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 768;
  const menuW = 160;
  const menuH = Math.max(44, actionCount.value * 40 + 10);
  const left = Math.max(8, Math.min(vw - menuW - 8, props.x));
  const top = Math.max(8, Math.min(vh - menuH - 8, props.y));
  return { left: `${left}px`, top: `${top}px` };
});

const selectionBarStyle = computed(() => {
  if (props.dockBottom) return undefined;
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1024;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 768;
  const menuW = actionCount.value > 1 ? 236 : 116;
  const menuH = 44;
  const left = Math.max(10, Math.min(Math.max(10, vw - menuW - 10), props.x));
  const top = Math.max(10, Math.min(Math.max(10, vh - menuH - 10), props.y));
  return { left: `${left}px`, top: `${top}px` };
});

function close() {
  emit('close');
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    close();
  }
}

watch(
  () => props.open && hasAnyAction.value,
  active => {
    if (active) {
      window.addEventListener('keydown', onKeydown, true);
      window.addEventListener('resize', close);
    } else {
      window.removeEventListener('keydown', onKeydown, true);
      window.removeEventListener('resize', close);
    }
  },
  { immediate: true }
);

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown, true);
  window.removeEventListener('resize', close);
});
</script>

<style scoped>
.tts-context-layer {
  position: fixed;
  inset: 0;
  z-index: 60;
}

.tts-context-menu {
  position: fixed;
  z-index: 60;
  min-width: 140px;
  padding: 5px;
  border: 1px solid color-mix(in oklab, var(--md-outline-variant) 55%, transparent);
  border-radius: 14px;
  background: var(--md-surface-container);
  color: var(--md-on-surface);
  box-shadow:
    0 2px 6px -2px color-mix(in oklab, var(--md-shadow-color-soft) 24%, transparent),
    0 12px 28px -10px color-mix(in oklab, var(--md-shadow-color-soft) 40%, transparent);
  user-select: none;
  -webkit-user-select: none;
}

.tts-context-menu.is-selection-bar {
  z-index: 55;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  max-width: calc(100vw - 20px);
  padding: 4px;
  border-radius: 9999px;
}

.tts-context-menu.is-selection-bar.is-docked-bottom {
  left: 50%;
  bottom: calc(max(var(--homura-safe-bottom, env(safe-area-inset-bottom, 0px)), 8px) + 52px);
  transform: translate3d(-50%, 0, 0);
}

.tts-context-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 36px;
  padding: 6px 12px;
  border: 0;
  border-radius: 10px;
  background: transparent;
  color: var(--md-on-surface);
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 140ms var(--md-ease-emphasized);
}

.tts-context-item.is-pill-item {
  width: auto;
  border-radius: 9999px;
  padding: 6px 13px;
}

.tts-context-item:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: -2px;
}

@media (hover: hover) and (pointer: fine) {
  .tts-context-item:hover {
    background: color-mix(in oklab, var(--md-primary-container) 56%, transparent);
  }
}

@media (pointer: coarse) {
  .tts-context-item {
    min-height: 44px;
    padding: 8px 14px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .tts-context-item {
    transition: none;
  }
}
</style>
