// Keyboard shortcuts. Single keys are used only when no text field has focus.
import { S, bus, beat, duration, region, save } from './state.js';
import { act } from './api.js';
import { engine } from './audio.js';
import { togglePlay, setMetronome, toggleRecord, saveProject } from './transport.js';
import { toggleMusicalKeyboard } from './keyboard.js';
import { openSettings, saveSettings } from './settings.js';
import { toast } from './ui.js';
import { duplicateSelected, splitSelected, deleteSelected, nudgeSelected, zoomBy, setZoom, newClipAt, cancelDrag, addLane } from './timeline.js';
import { lane } from './state.js';
import * as pr from './pianoroll.js';
import { showTab } from './deck.js';
import { importDialog, exportDialog, shortcutsDialog } from './dialogs.js';
import { closeMenu } from './ui.js';
import { t } from './i18n.js';

const inField = () => { const a = document.activeElement; return a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT' || a.isContentEditable); };
export function initShortcuts() {
  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
      e.preventDefault(); e.stopPropagation();
      if (inField()) document.activeElement.blur();
      saveProject();
    }
  }, true);
  document.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.isComposing || document.querySelector('.overlay')) return;
    if (document.querySelector('.menu')) { if (e.key === 'Escape') closeMenu(); return; }
    const mod = e.metaKey || e.ctrlKey;
    if (e.key === 'Escape') { if (pr.cancelGesture() || cancelDrag()) { e.preventDefault(); return; } if (!inField()) { S.sel.notes.clear(); S.sel.regions.clear(); S.sel.region = null; bus.emit('selection', {}); } return; }
    if (inField()) return;
    const k = e.key;
    if (!S.project && !(mod && k === ',') && k !== '?' && k !== '/') return;
    if (e.repeat && !k.startsWith('Arrow') && !['+', '=', '-'].includes(k)) { e.preventDefault(); return; }
    // Enter activates a focused button. Keep Space for transport after pointer clicks.
    if (k === 'Enter' && document.activeElement?.closest('button')) return;
    const piano = pr.isActive() && S.ui.deckTab === 'piano';
    const editingNotes = piano && (S.sel.notes.size || document.activeElement?.closest('.deck-piano'));
    if (k === ' ') { e.preventDefault(); togglePlay(); return; }
    if (k === 'Enter') { e.preventDefault(); engine.stop(); return; }
    if (k === 'Home') { e.preventDefault(); engine.seek(0); return; }
    if (mod && k.toLowerCase() === 'z') { e.preventDefault(); (e.shiftKey ? act.redo() : act.undo()).catch(() => {}); return; }
    if (mod && k.toLowerCase() === 'd') { e.preventDefault(); if (editingNotes) pr.duplicateNotes(); else duplicateSelected(); return; }
    if (mod && k.toLowerCase() === 'a') { e.preventDefault(); if (piano) pr.selectAll(); else { S.sel.regions = new Set(S.project?.regions.map((r) => r.id) || []); S.sel.region = S.project?.regions[0]?.id || null; bus.emit('selection', {}); } return; }
    if (mod && k.toLowerCase() === 'c') { if (piano && pr.copyNotes()) e.preventDefault(); return; }
    if (mod && k.toLowerCase() === 'x') { if (piano && pr.copyNotes()) { e.preventDefault(); pr.deleteNotes(); } return; }
    if (mod && k.toLowerCase() === 'v') { if (piano && pr.pasteNotes()) e.preventDefault(); return; }
    if (mod && k.toLowerCase() === 'i') { e.preventDefault(); importDialog(); return; }
    if (mod && e.shiftKey && k.toLowerCase() === 'e') { e.preventDefault(); exportDialog(); return; }
    if (mod && k.toLowerCase() === 'k') { e.preventDefault(); toggleMusicalKeyboard(); return; }
    if (mod && k === ',') { e.preventDefault(); openSettings(); return; }
    if (mod) return;
    if (k === 'Backspace' || k === 'Delete') { e.preventDefault(); if (editingNotes) pr.deleteNotes(); else deleteSelected(); return; }
    if (k === 'ArrowLeft' || k === 'ArrowRight') {
      e.preventDefault();
      const dir = k === 'ArrowLeft' ? -1 : 1;
      if (editingNotes) { pr.nudgeNotes(dir * beat() * (e.shiftKey ? 1 : S.ui.snap || 0.25), 0); return; }
      if (S.sel.regions.size) { nudgeSelected(dir * beat() * (e.shiftKey ? 4 : S.ui.snap || 1)); return; }
      engine.seek(Math.max(0, Math.min(duration(), engine.position() + dir * beat() * 4))); return;
    }
    if (k === 'ArrowUp' || k === 'ArrowDown') { if (piano && S.sel.notes.size) { e.preventDefault(); pr.nudgeNotes(0, (k === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 12 : 1)); } return; }
    if (k === 'K' && e.shiftKey) { const next = ((S.settings?.countIn ?? 1) + 1) % 3; saveSettings({ countIn: next }); toast('info', next ? t('数拍：{n} 小节', { n: next }) : t('数拍：关闭')); e.preventDefault(); return; }
    switch (k.toLowerCase()) {
      case 'r': toggleRecord(); break;
      case 'l': case 'c': act.setLoop({ enabled: !S.project?.loop.enabled }); break;
      case 'k': setMetronome(!S.metronome); break;
      case 'm': { const l = lane(S.sel.lane); if (l) act.setLane(l.id, { muted: !l.muted }, l.muted ? t('取消静音') : t('静音')); break; }
      case 's': { const l = lane(S.sel.lane); if (l) act.setLane(l.id, { solo: !l.solo }, l.solo ? t('取消独奏') : t('独奏')); break; }
      case 'e': S.ui.deck = !S.ui.deck; save('ui.deck', S.ui.deck); bus.emit('layout', {}); break;
      case 'y': S.ui.library = !S.ui.library; save('ui.library', S.ui.library); bus.emit('layout', {}); break;
      case 't': splitSelected(); break;
      case 'a': addLane('audio'); break;
      case 'i': addLane('midi'); break;
      case 'n': { const l = S.project?.lanes.find((l) => l.id === S.sel.lane && l.type === 'midi') || S.project?.lanes.find((l) => l.type === 'midi'); if (l) newClipAt(l.id, S.position); break; }
      case 'p': if (piano) pr.setPencil(true); break;
      case 'v': if (piano) pr.setPencil(false); break;
      case 'f': setZoom(1); break;
      case '=': case '+': zoomBy(1.5); break;
      case '-': zoomBy(1 / 1.5); break;
      case '1': showTab('track'); break;
      case '2': showTab('piano'); break;
      case '3': showTab('mixer'); break;
      case '4': S.ui.library = !S.ui.library; save('ui.library', S.ui.library); bus.emit('layout', {}); break;
      case '?': case '/': shortcutsDialog(); break;
      default: return;
    }
    e.preventDefault();
  });
}
