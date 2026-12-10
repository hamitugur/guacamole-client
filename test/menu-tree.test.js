const test = require('node:test');
const assert = require('node:assert');
const {build, buildRoot} = require('../menu-tree.js');

test('buildRoot: connections directly under ROOT appear at the top level', () => {
  const nodes = buildRoot({
    childConnectionGroups: [{identifier: '1', name: 'Web', childConnections: [{identifier: '7', name: 'web-01', protocol: 'ssh'}]}],
    childConnections: [{identifier: '20', name: 'root-01', protocol: 'ssh'}, {identifier: '21', name: 'root-rdp', protocol: 'rdp'}],
  });
  assert.deepStrictEqual(nodes.map((n) => [n.id, n.parent]), [
    ['conn_group_1', '#'], ['conn_7', 'conn_group_1'], ['conn_20', '#'], ['conn_21', '#'],
  ]);
  assert.strictEqual(nodes[2].type, 'file');
  assert.strictEqual(nodes[3].protocol, 'rdp');
});

test('buildRoot: missing parts or bad input', () => {
  assert.deepStrictEqual(buildRoot({}), []);
  assert.deepStrictEqual(buildRoot(null), []);
  assert.deepStrictEqual(buildRoot({childConnections: [{identifier: '1', name: 'only-root'}]}).map((n) => n.id), ['conn_1']);
  assert.deepStrictEqual(buildRoot({childConnectionGroups: [{identifier: '2', name: 'g'}]}).map((n) => n.id), ['conn_group_2']);
});

const conn = (identifier, name, protocol = 'ssh') => ({identifier, name, protocol});

test('groups with connections', () => {
  const nodes = build([{identifier: '1', name: 'Web', childConnections: [conn('7', 'web-01')]}]);
  assert.deepStrictEqual(nodes, [
    {id: 'conn_group_1', identifier: '1', parent: '#', text: 'Web', a_attr: {title: 'Web'}},
    {id: 'conn_7', parent: 'conn_group_1', identifier: '7', protocol: 'ssh', text: 'web-01',
      a_attr: {title: 'web-01'}, type: 'file'},
  ]);
});

test('a group with sub-groups AND its own connections shows both', () => {
  const nodes = build([{identifier: '1', name: 'Ops',
    childConnectionGroups: [{identifier: '2', name: 'Inner', childConnections: [conn('9', 'inner-01')]}],
    childConnections: [conn('8', 'ops-01'), conn('10', 'ops-02', 'rdp')]}]);
  assert.deepStrictEqual(nodes.map((n) => [n.id, n.parent]), [
    ['conn_group_1', '#'], ['conn_group_2', 'conn_group_1'], ['conn_9', 'conn_group_2'],
    ['conn_8', 'conn_group_1'], ['conn_10', 'conn_group_1'],
  ]);
  assert.strictEqual(nodes.find((n) => n.id === 'conn_10').protocol, 'rdp');
});

test('empty groups (no childConnections key) do not throw', () => {
  const nodes = build([{identifier: '5', name: 'Empty'}, {identifier: '6', name: 'Also empty', childConnections: []}]);
  assert.deepStrictEqual(nodes.map((n) => n.id), ['conn_group_5', 'conn_group_6']);
});

test('bad input yields nothing instead of throwing', () => {
  assert.deepStrictEqual(build(undefined), []);
  assert.deepStrictEqual(build('ROOT'), []);
  assert.deepStrictEqual(build([null, 3, {identifier: '1', name: 'G', childConnections: [null]}]).map((n) => n.id),
    ['conn_group_1']);
});

test('connection names stay plain text values (rendered with force_text)', () => {
  const nodes = build([{identifier: '1', name: '<b>x</b>', childConnections: [conn('2', '<img src=x onerror=alert(1)>')]}]);
  assert.strictEqual(nodes[1].text, '<img src=x onerror=alert(1)>');
  assert.strictEqual(nodes[1].protocol, 'ssh');
});
