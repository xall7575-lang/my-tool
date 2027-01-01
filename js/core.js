/* Alarm Sheet Converter: core logic. No DOM, no network. Used by the page and by the tests. */
(function (root) {
  'use strict';

  var FREE_LIMIT = 50;
  var PRIORITIES = ['Diagnostic', 'Low', 'Medium', 'High', 'Critical'];
  var ACK_MODES = ['Unused', 'Auto', 'Manual'];

  // ---------- Reading files ----------

  // Studio 5000 and Excel exports can be UTF-8, UTF-16 or Windows-1252.
  function decodeBytes(bytes) {
    if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
    if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch (e) {
      return new TextDecoder('windows-1252').decode(bytes);
    }
  }

  function parseDelimited(text, delim) {
    var rows = [], row = [], cell = '', quoted = false, i = 0;
    text = String(text).replace(/^\uFEFF/, '');
    function endCell() { row.push(cell); cell = ''; }
    function endRow() {
      endCell();
      if (row.some(function (c) { return c.trim() !== ''; })) rows.push(row);
      row = [];
    }
    for (; i < text.length; i++) {
      var ch = text[i];
      if (quoted) {
        if (ch === '"') {
          if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
        } else cell += ch;
      } else if (ch === '"' && cell.trim() === '') { cell = ''; quoted = true; }
      else if (ch === delim) endCell();
      else if (ch === '\n') endRow();
      else if (ch === '\r') { if (text[i + 1] !== '\n') endRow(); }
      else cell += ch;
    }
    if (cell !== '' || row.length) endRow();
    return rows;
  }

  // Picks the delimiter that appears on the most lines (tab wins ties, then semicolon).
  function detectDelimiter(text) {
    var lines = String(text).split(/\r\n|\r|\n/).filter(function (l) { return l.trim() !== ''; }).slice(0, 50);
    var best = ',', bestCount = 0;
    ['\t', ';', ','].forEach(function (d) {
      var n = lines.filter(function (l) { return l.replace(/"[^"]*"/g, '').indexOf(d) >= 0; }).length;
      if (n > bestCount) { best = d; bestCount = n; }
    });
    return best;
  }

  // Studio 5000 writes special characters in descriptions as $ codes.
  function decodeLogixText(s) {
    return String(s || '')
      .replace(/\$(\$|'|Q|N|L|R|T|P)/gi, function (_, c) {
        c = c.toUpperCase();
        if (c === '$') return '$';
        if (c === "'") return "'";
        if (c === 'Q') return '"';
        return ' ';
      })
      .replace(/\s+/g, ' ').trim();
  }

  function clean(s) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); }

  function parsePriority(s) {
    var k = clean(s).toLowerCase();
    for (var i = 0; i < PRIORITIES.length; i++) if (PRIORITIES[i].toLowerCase() === k) return PRIORITIES[i];
    return null;
  }

  // Splits "Alarms[3].5" into { base: "Alarms[3]", bit: 5 }. Returns null if there is no bit number.
  function splitBit(address) {
    var m = /^(.+)\.(\d{1,2})$/.exec(address);
    if (!m || Number(m[2]) > 63) return null;
    return { base: m[1], bit: Number(m[2]) };
  }

  function studioHeaderIndex(rows) {
    return rows.findIndex(function (r) {
      var c = r.map(function (x) { return x.trim().toUpperCase(); });
      return c[0] === 'TYPE' && c.indexOf('SCOPE') > 0 && c.indexOf('NAME') > 0 && c.indexOf('SPECIFIER') > 0;
    });
  }

  function parseStudio(rows, headerIndex) {
    var head = rows[headerIndex].map(function (x) { return x.trim().toUpperCase(); });
    var col = function (r, name) { var i = head.indexOf(name); return i < 0 ? '' : (r[i] || '').trim(); };
    var types = {}, out = [], skipped = { nonAlarmTags: 0, membersOfUnknownType: 0, programAliases: 0, otherAliases: 0 };
    var data = rows.slice(headerIndex + 1);
    var key = function (scope, name) { return (scope + '|' + name).toLowerCase(); };
    data.forEach(function (r) {
      if (col(r, 'TYPE').toUpperCase() === 'TAG') types[key(col(r, 'SCOPE'), col(r, 'NAME'))] = col(r, 'DATATYPE').toUpperCase();
    });
    data.forEach(function (r) {
      var type = col(r, 'TYPE').toUpperCase(), scope = col(r, 'SCOPE'), name = col(r, 'NAME');
      var spec = col(r, 'SPECIFIER'), text = decodeLogixText(col(r, 'DESCRIPTION'));
      var prefix = scope ? 'Program:' + scope + '.' : '';
      var dt = types[key(scope, name)] || '';
      var elemType = dt.replace(/\[.*$/, '');
      if (type === 'TAG') {
        if (dt === 'BOOL') out.push({ address: prefix + name, text: text });
        else skipped.nonAlarmTags++;
      } else if (type === 'COMMENT') {
        if (splitBit(spec)) {
          // The word's type is only certain when the bit sits directly on the tag or an array element.
          var direct = splitBit(spec).base.replace(/\[[^\]]*\]$/, '').toLowerCase() === name.toLowerCase();
          out.push({ address: prefix + spec, text: text, wordType: direct ? elemType : '' });
        } else if (elemType === 'BOOL' && /\[[^\]]*\]$/.test(spec)) {
          out.push({ address: prefix + spec, text: text });
        } else if (/^(SINT|INT|DINT|LINT|USINT|UINT|UDINT|ULINT|REAL|LREAL)$/.test(elemType)) {
          skipped.nonAlarmTags++; // a comment on a whole number, not on a bit
        } else skipped.membersOfUnknownType++;
      } else if (type === 'ALIAS') {
        var bit = splitBit(spec), target = (bit ? bit.base : spec).replace(/\[[^\]]*\]$/, '');
        var targetType = (types[key('', target)] || '').replace(/\[.*$/, '');
        if (scope) skipped.programAliases++; // could point at a program tag or a controller tag
        else if (bit) out.push({ address: spec, text: text || name, wordType: targetType });
        else if (targetType === 'BOOL' && /\[\d+\]$/.test(spec)) out.push({ address: spec, text: text || name });
        else skipped.otherAliases++; // a whole tag (a BOOL tag is already listed under its own name) or an unknown type
      }
    });
    return { format: 'studio', rows: out, skipped: skipped };
  }

  var COLUMNS = {
    address: ['address', 'plc address', 'plc tag', 'tag', 'tag name', 'tagname', 'opc item path', 'opcitempath', 'bit', 'trigger'],
    text: ['text', 'alarm text', 'description', 'message', 'alarm message', 'alarm', 'comment', 'alarm description'],
    priority: ['priority', 'severity'],
    folder: ['folder', 'group', 'area'],
    name: ['name', 'alarm name']
  };

  function parseGeneric(rows) {
    var first = (rows[0] || []).map(function (x) { return clean(x).toLowerCase(); });
    var map = {}, skipped = { missingAddress: 0, unknownPriority: 0 };
    Object.keys(COLUMNS).forEach(function (k) {
      for (var i = 0; i < COLUMNS[k].length && map[k] === undefined; i++) {
        var at = first.indexOf(COLUMNS[k][i]);
        if (at >= 0) map[k] = at;
      }
    });
    var hasHeader = map.address !== undefined && (map.text !== undefined || map.name !== undefined);
    if (!hasHeader) map = { address: 0, text: 1, priority: 2 };
    var out = [];
    rows.slice(hasHeader ? 1 : 0).forEach(function (r) {
      var get = function (k) { return map[k] === undefined ? '' : clean(r[map[k]]); };
      var address = get('address');
      if (!address) { skipped.missingAddress++; return; }
      var row = { address: address, text: get('text') || get('name') };
      if (get('name')) row.name = get('name');
      if (get('folder')) row.folder = get('folder');
      if (get('priority')) {
        var p = parsePriority(get('priority'));
        if (p) row.priority = p; else skipped.unknownPriority++;
      }
      out.push(row);
    });
    return { format: hasHeader ? 'table' : 'list', rows: out, skipped: skipped };
  }

  function parseInput(text) {
    // A Studio 5000 file re-saved or copied from Excel may use tabs or semicolons instead of commas.
    var delims = [',', '\t', ';'];
    for (var i = 0; i < delims.length; i++) {
      var rows = parseDelimited(text, delims[i]);
      var h = studioHeaderIndex(rows);
      if (h >= 0) return parseStudio(rows, h);
    }
    return parseGeneric(parseDelimited(text, detectDelimiter(text)));
  }

  // ---------- Building the import file ----------

  function safeName(s) {
    var n = clean(s).replace(/[^\p{L}\p{N}_ '()\-]/gu, '_').replace(/_{2,}/g, '_').replace(/_+$/, '').trim();
    n = n.replace(/^[^\p{L}\p{N}_]+/u, '');
    return n.slice(0, 120).trim() || 'Alarm';
  }

  function uniqueName(used, name) {
    var n = name, i = 2;
    while (used.has(n.toLowerCase())) n = name + '_' + i++;
    used.add(n.toLowerCase());
    return n;
  }

  // Classic Siemens notation to the address style of the Ignition S7 driver.
  function siemensAddress(a) {
    var m = /^DB(\d+)[.,]\s*(?:DB)?X(\d+)\.([0-7])$/i.exec(a);
    if (m) return 'DB' + m[1] + ',X' + m[2] + '.' + m[3];
    m = /^([IQM])X?(\d+)\.([0-7])$/i.exec(a);
    if (m) return m[1].toUpperCase() + 'X' + m[2] + '.' + m[3];
    return a;
  }

  // The Ignition Logix driver exposes a BOOL array as 32-bit words: Flags[33] in the PLC is Flags[1].1 in the driver.
  // An alarm address that ends in an array index with no bit number can only be a BOOL array element.
  function logixAddress(a) {
    var m = /^(.+)\[(\d+)\]$/.exec(a);
    return m ? m[1] + '[' + Math.floor(Number(m[2]) / 32) + '].' + (Number(m[2]) % 32) : a;
  }

  // Full paths that the user typed ("ns=1;s=..." or "[Device]...") are left alone.
  function driverAddress(address, s) {
    if (/^ns=\d+;/i.test(address) || address[0] === '[') return address;
    return s.platform === 'siemens' ? siemensAddress(address) : logixAddress(address);
  }

  function opcPath(address, s) {
    if (/^ns=\d+;/i.test(address)) return address;
    if (address[0] === '[') return 'ns=1;s=' + address;
    return 'ns=1;s=[' + s.device + ']' + driverAddress(address, s);
  }

  // Rules are lines such as "e-stop, fire = Critical". The first match wins.
  function parseRules(text) {
    var rules = [], bad = [];
    String(text || '').split(/\r?\n/).forEach(function (line) {
      if (!line.trim()) return;
      var at = line.lastIndexOf('=');
      var p = at < 0 ? null : parsePriority(line.slice(at + 1));
      var words = at < 0 ? [] : line.slice(0, at).split(',').map(function (w) { return clean(w).toLowerCase(); }).filter(Boolean);
      if (p && words.length) rules.push({ words: words, priority: p }); else bad.push(line.trim());
    });
    return { rules: rules, bad: bad };
  }

  function priorityFor(row, s) {
    if (row.priority) return row.priority;
    var t = (row.text || '').toLowerCase();
    var hit = (s.rules || []).find(function (r) { return r.words.some(function (w) { return t.indexOf(w) >= 0; }); });
    return hit ? hit.priority : s.priority;
  }

  function wordDataType(rows) {
    var t = (rows.find(function (r) { return r.wordType; }) || {}).wordType || '';
    if (t === 'SINT' || t === 'USINT') return 'Int1';
    if (t === 'INT' || t === 'UINT') return 'Int2';
    if (t === 'LINT' || t === 'ULINT') return 'Int8';
    return rows.some(function (r) { return splitBit(logixAddress(r.address)).bit > 31; }) ? 'Int8' : 'Int4';
  }

  function makeAlarm(row, s, mode, bit) {
    var text = clean(row.text);
    var a = { name: safeName(row.name || text || row.address) };
    if (text && text !== a.name) a.label = text;
    a.mode = mode;
    if (mode === 'Bit') { a.bitPosition = bit; if (s.activeWhen === 0) a.bitOnZero = true; }
    else a.setpointA = s.activeWhen === 0 ? 0 : 1;
    a.priority = priorityFor(row, s);
    a.ackMode = s.ackMode;
    if (s.onDelay > 0) a.timeOnDelaySeconds = s.onDelay;
    if (s.offDelay > 0) a.timeOffDelaySeconds = s.offDelay;
    if (s.displayPath === 'text' && text) a.displayPath = text;
    if (s.displayPath === 'folder' && text) a.displayPath = [row.folder, text].filter(Boolean).join('/');
    return a;
  }

  function sourceTag(address) {
    var b = splitBit(address);
    return (b ? b.base : address).replace(/\[[^\]]*\]$/, '');
  }

  function buildImport(rows, settings) {
    var s = Object.assign({
      device: 'PLC', opcServer: 'Ignition OPC UA Server', platform: 'logix', layout: 'bit', priority: 'Medium',
      ackMode: 'Manual', onDelay: 0, offDelay: 0, activeWhen: 1, rootFolder: '', folderPerTag: false,
      displayPath: 'none', rules: []
    }, settings);
    var top = { tags: [], used: new Set(), folders: {} };

    function folderAt(path) {
      return path.reduce(function (at, part) {
        var key = part.toLowerCase();
        if (!at.folders[key]) {
          var f = { name: uniqueName(at.used, safeName(part)), tagType: 'Folder', tags: [] };
          at.tags.push(f);
          at.folders[key] = { tags: f.tags, used: new Set(), folders: {} };
        }
        return at.folders[key];
      }, top);
    }
    function split(p) { return String(p || '').split('/').map(clean).filter(Boolean); }
    function place(row, tag) {
      var path = split(s.rootFolder).concat(split(row.folder));
      if (s.folderPerTag && !row.folder) path.push(sourceTag(row.address));
      var f = folderAt(path);
      tag.name = uniqueName(f.used, tag.name);
      f.tags.push(tag);
    }
    function baseTag(name, path, dataType) {
      return {
        name: name, tagType: 'AtomicTag', valueSource: 'opc', opcServer: s.opcServer,
        opcItemPath: path, dataType: dataType, alarms: []
      };
    }

    // The base is already in driver form, so it must not be mapped a second time.
    function wordPath(base) {
      if (/^ns=\d+;/i.test(base)) return base;
      return base[0] === '[' ? 'ns=1;s=' + base : 'ns=1;s=[' + s.device + ']' + base;
    }

    var words = new Map();
    rows.forEach(function (row) {
      var bit = s.layout === 'word' && s.platform !== 'siemens' ? splitBit(driverAddress(row.address, s)) : null;
      if (bit) {
        var k = split(row.folder).join('/').toLowerCase() + '|' + bit.base.toLowerCase();
        if (!words.has(k)) {
          var group = { rows: [], base: bit.base, tag: baseTag(safeName(bit.base), wordPath(bit.base), 'Int4'), used: new Set() };
          words.set(k, group);
          place(row, group.tag);
        }
        var g = words.get(k), a = makeAlarm(row, s, 'Bit', bit.bit);
        a.name = uniqueName(g.used, a.name);
        g.rows.push(row);
        g.tag.alarms.push(a);
      } else {
        var tag = baseTag(safeName(row.address.replace(/^(ns=\d+;s=)?\[[^\]]*\]/i, '')), opcPath(row.address, s), 'Boolean');
        tag.alarms.push(makeAlarm(row, s, 'Equality'));
        place(row, tag);
      }
    });
    words.forEach(function (g) { g.tag.dataType = wordDataType(g.rows); });
    return { tags: top.tags };
  }

  function checkRows(rows) {
    var seen = new Set(), res = { duplicates: [], noText: 0, oddAddresses: [] };
    rows.forEach(function (r) {
      var k = r.address.toLowerCase();
      if (seen.has(k)) res.duplicates.push(r.address);
      seen.add(k);
      if (!clean(r.text)) res.noText++;
      if (/\s/.test(r.address) && !/^(ns=|\[)/i.test(r.address)) res.oddAddresses.push(r.address);
    });
    return res;
  }

  function applyLimit(rows, isPro) { return isPro ? rows : rows.slice(0, FREE_LIMIT); }

  // Reads Gumroad's documented license reply.
  function readLicenseReply(reply) {
    if (!reply || reply.success !== true || !reply.purchase) return { ok: false, message: 'That key was not recognised for this product. Check for missing characters.' };
    var p = reply.purchase;
    if (p.refunded || p.chargebacked || (p.disputed && !p.dispute_won)) return { ok: false, message: 'That purchase was refunded or disputed, so the key no longer works.' };
    return { ok: true, message: 'Pro is unlocked in this browser.' };
  }

  var api = {
    FREE_LIMIT: FREE_LIMIT, PRIORITIES: PRIORITIES, ACK_MODES: ACK_MODES, decodeBytes: decodeBytes,
    parseDelimited: parseDelimited, detectDelimiter: detectDelimiter, decodeLogixText: decodeLogixText,
    parsePriority: parsePriority, splitBit: splitBit, parseInput: parseInput, safeName: safeName,
    siemensAddress: siemensAddress, logixAddress: logixAddress, opcPath: opcPath, parseRules: parseRules, priorityFor: priorityFor,
    buildImport: buildImport, checkRows: checkRows, applyLimit: applyLimit, readLicenseReply: readLicenseReply
  };
  root.AlarmCore = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
