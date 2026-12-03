/**
 * broadcast-keys.js — pure helpers for the broadcast ("write to several
 * panes") feature. No Electron dependency so it can be unit-tested.
 *
 * Turns a `before-input-event` input into the events to replay with
 * webContents.sendInputEvent, turns pasted text into key events, and builds
 * comparable signatures for accelerators / inputs (so app shortcuts are never
 * broadcast).
 */
'use strict';

// before-input-event `key` -> sendInputEvent keyCode (Electron accelerator names)
const NAMED = {
  Enter: 'Enter',
  Tab: 'Tab',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Escape: 'Escape',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  Insert: 'Insert',
};

// Pure modifier / lock keys: their state travels in `modifiers` of the other
// events, so they are not replayed on their own.
const MODIFIER_KEYS = new Set([
  'Shift', 'Control', 'Alt', 'Meta', 'AltGraph', 'CapsLock', 'NumLock',
  'ScrollLock', 'OS', 'Super', 'Hyper', 'Fn', 'FnLock', 'Dead', 'Unidentified',
]);

function modifiersOf(input) {
  const m = [];
  if (input.shift) m.push('shift');
  if (input.control) m.push('control');
  if (input.alt) m.push('alt');
  if (input.meta) m.push('meta');
  return m;
}

/**
 * Modifiers for an event that just types character `c`.
 *
 * sendInputEvent maps a one-character keyCode through a US layout: 'A'
 * becomes the A key WITHOUT Shift (DOM key 'a'), while '@', '!', '"' ... get
 * Shift added automatically. So an uppercase ASCII letter needs an explicit
 * Shift, otherwise the target sees keydown 'a' and its before-input-event
 * reports key 'a' — which neither matches the injected keyCode 'A' (main.js
 * loop guard misses the echo and every pane re-broadcasts an extra 'a') nor
 * lets Guacamole release the right keysym on keyup.
 * Everything else gets no modifier: the produced character already carries
 * the effect of Shift / Option / AltGr, and an extra Shift on a key Electron
 * cannot map (ç, Ş, İ ...) would stay pressed in Guacamole.
 */
function textModifiers(c) {
  return c >= 'A' && c <= 'Z' ? ['shift'] : [];
}

/**
 * Events to replay for one before-input-event `input`
 * ({type:'keyDown'|'keyUp', key, shift, control, alt, meta}).
 * A printable keyDown becomes keyDown + char (like a real keystroke);
 * keyUp stays a single keyUp. Returns [] for events that must not be replayed.
 * `platform` (default process.platform) decides what Alt means: on macOS
 * Option+key types a character (Turkish Q: Option+Q = '@'), elsewhere Alt+key
 * is a shortcut and Ctrl+Alt+key is AltGr.
 */
function eventsFor(input, platform = process.platform) {
  if (!input || (input.type !== 'keyDown' && input.type !== 'keyUp')) return [];
  const k = input.key;
  if (typeof k !== 'string' || k === '' || MODIFIER_KEYS.has(k)) return [];

  let keyCode;
  let text = null;
  if (NAMED[k]) {
    keyCode = NAMED[k];
  } else if (/^F([1-9]|1[0-2])$/.test(k)) {
    keyCode = k;
  } else if (k === ' ') {
    keyCode = 'Space';
    text = ' ';
  } else if ([...k].length === 1) {
    keyCode = k; // the produced character itself (ç, ğ, İ, ', \ ...)
    text = k;
  } else {
    return [];
  }

  let modifiers = modifiersOf(input);
  let typesText = false;
  if (text !== null && !input.meta) {
    if (!input.control && !input.alt) typesText = true; // plain / Shift+key
    else if (input.alt && !input.control && platform === 'darwin') typesText = true; // Option char
    else if (input.alt && input.control && platform !== 'darwin' && !/^[a-z]$/i.test(k)) typesText = true; // AltGr char
  }
  if (typesText) modifiers = textModifiers(text);

  if (input.type === 'keyUp') return [{ type: 'keyUp', keyCode, modifiers }];

  const out = [{ type: 'keyDown', keyCode, modifiers }];
  // Ctrl+<key> / Cmd+<key> are shortcuts, not text; Alt+<key> off macOS
  // (e.g. Alt+B in bash) keeps its char with Alt, as before.
  const shortcut = input.meta || (input.control && !typesText);
  if (text !== null && !shortcut) out.push({ type: 'char', keyCode: text, modifiers });
  return out;
}

/** Key events (down, char, up per character) that type `text`. */
function textToEvents(text) {
  const out = [];
  const chars = [...String(text)];
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i];
    let key = c;
    if (c === '\r' && chars[i + 1] === '\n') continue; // CRLF -> one Enter (on the \n)
    if (c === '\r' || c === '\n') key = 'Enter';
    else if (c === '\t') key = 'Tab';
    else if (c < ' ') continue; // other control characters
    out.push(...eventsFor({ type: 'keyDown', key }));
    out.push(...eventsFor({ type: 'keyUp', key }));
  }
  return out;
}

// ---------- app shortcut signatures ----------

const KEY_ALIASES = {
  arrowleft: 'left', arrowright: 'right', arrowup: 'up', arrowdown: 'down',
  return: 'enter', esc: 'escape', ' ': 'space', plus: '+',
};

function keyName(key) {
  const k = String(key).toLowerCase();
  return KEY_ALIASES[k] || k;
}

/** Signature of a before-input-event input, e.g. 'ca+left'. */
function inputSig(input) {
  return (input.meta ? 'm' : '') + (input.control ? 'c' : '') + (input.alt ? 'a' : '') +
    (input.shift ? 's' : '') + '+' + keyName(input.key);
}

/** Signature of an Electron accelerator string such as 'CmdOrCtrl+Shift+D'. */
function acceleratorSig(accelerator, isMac) {
  const parts = accelerator.split('+');
  // A trailing '+' key ('CmdOrCtrl+Plus' is the usual spelling, but be safe)
  const key = parts.pop();
  let sig = { m: false, c: false, a: false, s: false };
  for (const p of parts) {
    switch (p.toLowerCase()) {
      case 'cmdorctrl': case 'commandorcontrol': if (isMac) sig.m = true; else sig.c = true; break;
      case 'cmd': case 'command': case 'super': case 'meta': sig.m = true; break;
      case 'ctrl': case 'control': sig.c = true; break;
      case 'alt': case 'option': sig.a = true; break;
      case 'shift': sig.s = true; break;
      default: break;
    }
  }
  return (sig.m ? 'm' : '') + (sig.c ? 'c' : '') + (sig.a ? 'a' : '') + (sig.s ? 's' : '') +
    '+' + keyName(key);
}

module.exports = { eventsFor, textToEvents, inputSig, acceleratorSig, keyName };
