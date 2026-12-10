const test = require('node:test');
const assert = require('node:assert');
const {action} = require('../modal-keys.js');

const k = (key, extra = {}) => Object.assign({key}, extra);

test('Tab / Shift+Tab move between buttons and wrap', () => {
  assert.deepStrictEqual(action(k('Tab'), 0, 2), {type: 'move', index: 1});
  assert.deepStrictEqual(action(k('Tab'), 1, 2), {type: 'move', index: 0});
  assert.deepStrictEqual(action(k('Tab', {shiftKey: true}), 0, 2), {type: 'move', index: 1});
  assert.deepStrictEqual(action(k('Tab', {shiftKey: true}), 1, 3), {type: 'move', index: 0});
});

test('ArrowRight / ArrowLeft move between buttons and wrap', () => {
  assert.deepStrictEqual(action(k('ArrowRight'), 0, 2), {type: 'move', index: 1});
  assert.deepStrictEqual(action(k('ArrowRight'), 1, 2), {type: 'move', index: 0});
  assert.deepStrictEqual(action(k('ArrowLeft'), 0, 2), {type: 'move', index: 1});
  assert.deepStrictEqual(action(k('ArrowLeft'), 2, 3), {type: 'move', index: 1});
});

test('Enter activates the selected button, Escape cancels', () => {
  assert.deepStrictEqual(action(k('Enter'), 0, 2), {type: 'activate', index: 0});
  assert.deepStrictEqual(action(k('Enter'), 1, 2), {type: 'activate', index: 1});
  assert.deepStrictEqual(action(k('Escape'), 1, 2), {type: 'cancel'});
});

test('an auto-repeated Enter (held before the modal opened) does not answer', () => {
  assert.deepStrictEqual(action(k('Enter', {repeat: true}), 1, 2), {type: 'block'});
  assert.deepStrictEqual(action(k('Enter', {shiftKey: true}), 1, 2), {type: 'block'});
});

test('Space and ordinary keys are swallowed', () => {
  for (const key of [' ', 'a', 'Ş', 'Backspace', 'ArrowUp', 'ArrowDown', 'Shift', 'Alt', 'F5']) {
    assert.deepStrictEqual(action(k(key), 0, 2), {type: 'block'}, key);
  }
  assert.deepStrictEqual(action(k('ArrowRight', {altKey: true}), 0, 2), {type: 'block'});
});

test('Cmd / Ctrl combinations pass (menu shortcuts)', () => {
  assert.deepStrictEqual(action(k('r', {metaKey: true}), 0, 2), {type: 'pass'});
  assert.deepStrictEqual(action(k('Enter', {ctrlKey: true}), 0, 2), {type: 'pass'});
});

test('bad input stays in range', () => {
  assert.deepStrictEqual(action(k('Tab'), 5, 2), {type: 'move', index: 0});
  assert.deepStrictEqual(action(k('Enter'), -1, 2), {type: 'activate', index: 1});
  assert.deepStrictEqual(action(k('Tab'), 0, 0), {type: 'move', index: 0});
  assert.deepStrictEqual(action(null, 0, 2), {type: 'block'});
});
