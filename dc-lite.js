/*
 * dc-lite.js
 * A small standalone runtime for the portfolio pages. It reads the page's template
 * (<x-dc>), its component class (<script type="text/x-dc" data-dc-script>), and renders
 * it in the browser, re-rendering whenever setState() is called.
 * Supported template syntax: {{ path }} holes, sc-if, sc-for, dc-import and onClick-style events.
 */
(function () {
  'use strict';

  class DCLogic {
    constructor(props) {
      this.props = props || {};
      this.state = {};
      this._host = null;
    }
    setState(patch) {
      var p = typeof patch === 'function' ? patch(this.state) : patch;
      Object.assign(this.state, p || {});
      if (this._host) this._host.schedule();
    }
    renderVals() { return {}; }
  }
  window.DCLogic = DCLogic;

  var HOLE_WHOLE = /^\s*\{\{\s*([^{}]+?)\s*\}\}\s*$/;
  var HOLE_ANY = /\{\{\s*([^{}]+?)\s*\}\}/g;

  function lookup(path, scope) {
    path = String(path).trim();
    if (path === 'true') return true;
    if (path === 'false') return false;
    if (path === 'null' || path === 'undefined') return null;
    if (/^-?\d+(\.\d+)?$/.test(path)) return Number(path);
    var parts = path.split('.');
    var v = scope[parts[0]];
    for (var i = 1; i < parts.length; i++) {
      if (v == null) return undefined;
      v = v[parts[i]];
    }
    return v;
  }
  function interpolate(str, scope) {
    return str.replace(HOLE_ANY, function (m, p) {
      var v = lookup(p, scope);
      return v == null || v === false ? '' : String(v);
    });
  }
  function camel(s) { return s.replace(/-([a-z])/g, function (m, c) { return c.toUpperCase(); }); }

  function readComponent(root, defaultsFrom) {
    var scriptEl = defaultsFrom;
    var code = scriptEl ? scriptEl.textContent : '';
    var defaults = {};
    if (scriptEl && scriptEl.getAttribute('data-props')) {
      try {
        var meta = JSON.parse(scriptEl.getAttribute('data-props'));
        Object.keys(meta).forEach(function (k) {
          if (k.charAt(0) !== '$' && meta[k] && 'default' in meta[k]) defaults[k] = meta[k].default;
        });
      } catch (e) { /* ignore */ }
    }
    var Component = null;
    if (code.trim()) {
      Component = new Function('DCLogic', code + '\n;return Component;')(DCLogic);
    }
    return { Component: Component, defaults: defaults };
  }

  var registry = {}; // imported components: name -> { nodes, Component, defaults }

  function registerFromEmbedded() {
    var el = document.getElementById('dc-components');
    if (!el) return;
    var data = JSON.parse(el.textContent);
    Object.keys(data).forEach(function (name) {
      var d = data[name];
      var doc = new DOMParser().parseFromString('<!doctype html><body>' + d.html + '</body>', 'text/html');
      var scr = doc.createElement('script');
      scr.setAttribute('data-props', d.props || '{}');
      scr.textContent = d.code || '';
      var comp = readComponent(null, scr);
      registry[name] = { nodes: Array.prototype.slice.call(doc.body.childNodes), Component: comp.Component, defaults: comp.defaults };
      if (d.head) {
        var h = new DOMParser().parseFromString('<!doctype html><body>' + d.head + '</body>', 'text/html');
        Array.prototype.slice.call(h.body.childNodes).forEach(function (n) { document.head.appendChild(document.importNode(n, true)); });
      }
    });
  }

  function renderNodes(nodes, scope, out) {
    for (var i = 0; i < nodes.length; i++) renderNode(nodes[i], scope, out);
  }

  function renderNode(node, scope, out) {
    if (node.nodeType === 3) {
      var t = node.nodeValue;
      out.appendChild(document.createTextNode(t.indexOf('{{') >= 0 ? interpolate(t, scope) : t));
      return;
    }
    if (node.nodeType !== 1) return;
    var tag = node.localName;

    if (tag === 'sc-if') {
      var cond = lookup((node.getAttribute('value') || '').replace(/^\{\{|\}\}$/g, ''), scope);
      if (cond) renderNodes(node.childNodes, scope, out);
      return;
    }
    if (tag === 'sc-for') {
      var listPath = (node.getAttribute('list') || '').replace(/^\s*\{\{|\}\}\s*$/g, '');
      var list = lookup(listPath, scope) || [];
      var as = node.getAttribute('as') || 'item';
      for (var i = 0; i < list.length; i++) {
        var s2 = Object.create(scope);
        s2[as] = list[i];
        s2.$index = i;
        renderNodes(node.childNodes, s2, out);
      }
      return;
    }
    if (tag === 'dc-import') {
      var name = node.getAttribute('name');
      var reg = registry[name];
      if (!reg) return;
      var props = Object.assign({}, reg.defaults);
      Array.prototype.forEach.call(node.attributes, function (a) {
        if (a.name === 'name' || a.name.indexOf('hint-') === 0) return;
        var m = HOLE_WHOLE.exec(a.value);
        props[camel(a.name)] = m ? lookup(m[1], scope) : (a.value.indexOf('{{') >= 0 ? interpolate(a.value, scope) : a.value);
      });
      var inst = reg.Component ? new reg.Component(props) : new DCLogic(props);
      var vals = inst.renderVals ? inst.renderVals() : {};
      renderNodes(reg.nodes, vals, out);
      return;
    }
    if (tag === 'helmet') return;

    var el = document.createElementNS(node.namespaceURI, node.localName);
    Array.prototype.forEach.call(node.attributes, function (a) {
      var name = a.name;
      if (name.indexOf('hint-') === 0) return;
      var m = HOLE_WHOLE.exec(a.value);
      if (name.length > 2 && name.slice(0, 2) === 'on') {
        if (m) {
          var fn = lookup(m[1], scope);
          if (typeof fn === 'function') el.addEventListener(name.slice(2).toLowerCase(), function (e) { fn(e); });
        }
        return;
      }
      if (m) {
        var raw = lookup(m[1], scope);
        if (raw === false || raw == null) return;
        if (raw === true) { el.setAttribute(name, ''); return; }
        el.setAttribute(name, String(raw));
        return;
      }
      el.setAttribute(name, a.value.indexOf('{{') >= 0 ? interpolate(a.value, scope) : a.value);
    });
    renderNodes(node.childNodes, scope, el);
    out.appendChild(el);
  }

  function boot() {
    var tpl = document.getElementById('dc-src');
    var xdc = tpl ? tpl.content : document.querySelector('x-dc');
    var scriptEl = document.querySelector('script[data-dc-script]');
    if (!xdc) return;
    registerFromEmbedded();

    var helmet = xdc.querySelector('helmet');
    if (helmet) {
      Array.prototype.slice.call(helmet.children).forEach(function (c) { document.head.appendChild(c); });
      helmet.remove();
    }
    var nodes = Array.prototype.slice.call(xdc.childNodes).map(function (n) { return n.cloneNode(true); });
    var rootEl = document.createElement('div');
    rootEl.id = 'dc-root';
    var anchor = tpl || xdc;
    anchor.parentNode.insertBefore(rootEl, anchor);
    anchor.remove();

    var comp = readComponent(null, scriptEl);
    var props = Object.assign({}, comp.defaults);
    var inst = comp.Component ? new comp.Component(props) : new DCLogic(props);
    var pending = false, mounted = false;

    function render() {
      pending = false;
      var vals = inst.renderVals ? inst.renderVals() : {};
      var frag = document.createDocumentFragment();
      renderNodes(nodes, vals, frag);
      var y = window.scrollX, sy = window.scrollY;
      var h = rootEl.offsetHeight;
      if (h) rootEl.style.minHeight = h + 'px';
      rootEl.replaceChildren(frag);
      rootEl.style.minHeight = '';
      if (mounted) window.scrollTo(y, sy);
      if (!mounted) {
        mounted = true;
        if (inst.componentDidMount) inst.componentDidMount();
        if (location.hash) { var t = document.getElementById(location.hash.slice(1)); if (t) t.scrollIntoView(); }
      } else if (inst.componentDidUpdate) {
        inst.componentDidUpdate();
      }
    }
    inst._host = {
      schedule: function () {
        if (pending) return;
        pending = true;
        Promise.resolve().then(render);
      }
    };
    window.addEventListener('beforeunload', function () { if (inst.componentWillUnmount) inst.componentWillUnmount(); });
    render();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
