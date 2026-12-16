// Compatibility shim: the musical typing keyboard lives in keyboard.js (routes through the selected
// track's channel, feeds recording and MIDI highlighting). Older imports keep working through this module.
export { toggleMusicalKeyboard as toggleKeyboard, closeMusicalKeyboard as closeKeyboard, isMusicalKeyboardOpen as keyboardIsOpen } from './keyboard.js';
export function initTypingPiano() { /* ⌘K is bound in shortcuts.js */ }
