/**
 * menu-tree.js — turns Guacamole's connection group tree into the flat node
 * list jsTree takes. No DOM / Electron dependency: works in the renderer
 * (window.MenuTree) and in Node (module.exports).
 *
 * Guacamole leaves out childConnectionGroups / childConnections when they are
 * empty, and a group can have both sub-groups and its own connections.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MenuTree = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const GROUP = 'conn_group_';
  const CONN = 'conn_';
  const list = (v) => (Array.isArray(v) ? v : []);

  function addConnections(conns, parent, out) {
    list(conns).forEach((conn) => {
      if (!conn || typeof conn !== 'object') return;
      out.push({
        id: CONN + conn.identifier,
        parent,
        identifier: conn.identifier,
        protocol: typeof conn.protocol === 'string' ? conn.protocol : undefined,
        text: conn.name,
        a_attr: {title: conn.name},
        type: 'file',
      });
    });
  }

  /** @returns {object[]} jsTree nodes for `groups` (and everything below), under `parent`. */
  function build(groups, parent = '#', out = []) {
    list(groups).forEach((group) => {
      if (!group || typeof group !== 'object') return;
      out.push({
        id: GROUP + group.identifier,
        identifier: group.identifier,
        parent,
        text: group.name,
        a_attr: {title: group.name},
      });
      build(group.childConnectionGroups, GROUP + group.identifier, out);
      addConnections(group.childConnections, GROUP + group.identifier, out);
    });
    return out;
  }

  /**
   * Whole tree from the ROOT group ({childConnectionGroups, childConnections}):
   * its groups, then the connections directly under ROOT, at the top level.
   */
  function buildRoot(root) {
    const r = root && typeof root === 'object' ? root : {};
    const out = build(r.childConnectionGroups, '#');
    addConnections(r.childConnections, '#', out);
    return out;
  }

  return {build, buildRoot};
});
