/* Page behaviour. All list data stays in this page. The only network call is the license check. */
(function () {
  'use strict';
  var C = window.AlarmCore, CFG = window.APP_CONFIG, PAGE = 100, KEY = 'alarm-sheet-pro';
  var $ = function (id) { return document.getElementById(id); };
  var rows = [], page = 0, rules = [], pro = load();

  var SAMPLE = [
    'TYPE,SCOPE,NAME,DESCRIPTION,DATATYPE,SPECIFIER,ATTRIBUTES',
    'TAG,,HMI_Alarms,"Alarm words","DINT[2]","","(RADIX := Decimal)"',
    'COMMENT,,HMI_Alarms,"Pump 1 failed to start",,"HMI_Alarms[0].0"',
    'COMMENT,,HMI_Alarms,"Pump 1 overload tripped",,"HMI_Alarms[0].1"',
    'COMMENT,,HMI_Alarms,"Tank 3 level high warning",,"HMI_Alarms[0].2"',
    'COMMENT,,HMI_Alarms,"Conveyor 2 E-stop pressed",,"HMI_Alarms[1].0"',
    'COMMENT,,HMI_Alarms,"Conveyor 2 jam",,"HMI_Alarms[1].1"',
    'TAG,,Air_Pressure_Low,"Main air pressure low","BOOL","","(RADIX := Decimal)"'
  ].join('\n');

  // Storage can be blocked, for example in private windows.
  function load() { try { return !!localStorage.getItem(KEY); } catch (e) { return false; } }
  function save(key) { try { localStorage.setItem(KEY, key); return true; } catch (e) { return false; } }

  function say(id, text, cls) {
    var p = document.createElement('p');
    p.textContent = text;
    if (cls) p.className = cls;
    $(id).replaceChildren(p);
  }
  function plural(n, one) { return n + ' ' + one + (n === 1 ? '' : 's'); }

  function readList(text) {
    var r = C.parseInput(text), s = r.skipped, notes = [];
    rows = r.rows.map(function (x) { x.use = true; return x; });
    page = 0;
    $('filter').value = '';
    if (!rows.length) {
      say('readStatus', r.format === 'studio'
        ? 'This is a Studio 5000 export, but it has no BOOL tags and no descriptions on bits. Alarm texts must be stored as descriptions on the bits.'
        : 'No alarms found. Each line needs an address and an alarm text.', 'bad');
    } else {
      if (s.nonAlarmTags) notes.push(plural(s.nonAlarmTags, 'other entry').replace('entrys', 'entries') + ' skipped (not a single bit)');
      if (s.membersOfUnknownType) notes.push(plural(s.membersOfUnknownType, 'structure member') + ' skipped (the export does not give the data type)');
      if (s.programAliases) notes.push(plural(s.programAliases, 'program alias').replace('aliass', 'aliases') + ' skipped');
      if (s.otherAliases) notes.push(plural(s.otherAliases, 'alias').replace('aliass', 'aliases') + ' skipped (not pointing at a single bit in a word or BOOL array)');
      if (s.missingAddress) notes.push(plural(s.missingAddress, 'line') + ' skipped without an address');
      if (s.unknownPriority) notes.push(plural(s.unknownPriority, 'unknown priority').replace('prioritys', 'priorities') + ' replaced by your settings');
      say('readStatus', 'Found ' + plural(rows.length, 'alarm') + (notes.length ? '. ' + notes.join('; ') : '') + '.', 'ok');
    }
    render();
  }

  function settings() {
    var v = function (id) { return $(id).value.trim(); };
    return {
      device: v('device'), opcServer: v('opcServer'), platform: v('platform'), layout: v('layout'), priority: v('priority'),
      ackMode: v('ackMode'), activeWhen: Number(v('activeWhen')), displayPath: v('displayPath'), rootFolder: v('rootFolder'),
      onDelay: Math.max(0, Number(v('onDelay')) || 0), offDelay: Math.max(0, Number(v('offDelay')) || 0),
      folderPerTag: $('folderPerTag').checked, rules: rules
    };
  }

  function shown() {
    var f = $('filter').value.trim().toLowerCase();
    return f ? rows.filter(function (r) { return (r.address + ' ' + r.text).toLowerCase().indexOf(f) >= 0; }) : rows;
  }

  function makeRow(r, s) {
    var tr = document.createElement('tr');
    function cell(el) { var td = document.createElement('td'); td.append(el); tr.append(td); }
    var use = document.createElement('input');
    use.type = 'checkbox'; use.checked = r.use; use.setAttribute('aria-label', 'Use ' + r.address);
    use.addEventListener('change', function () { r.use = use.checked; update(); });
    var text = document.createElement('input');
    text.value = r.text; text.setAttribute('aria-label', 'Alarm text for ' + r.address);
    var pr = document.createElement('select');
    pr.setAttribute('aria-label', 'Priority for ' + r.address);
    C.PRIORITIES.forEach(function (p) { pr.add(new Option(p, p)); });
    pr.value = C.priorityFor(r, s);
    pr.addEventListener('change', function () { r.priority = pr.value; update(); });
    text.addEventListener('change', function () { r.text = text.value; pr.value = C.priorityFor(r, settings()); update(); });
    cell(use); cell(r.address); cell(text); cell(pr);
    return tr;
  }

  function render() {
    var list = shown(), pages = Math.max(1, Math.ceil(list.length / PAGE)), s = settings();
    page = Math.min(page, pages - 1);
    $('empty').hidden = rows.length > 0;
    $('review').hidden = !rows.length;
    $('rows').replaceChildren.apply($('rows'), list.slice(page * PAGE, (page + 1) * PAGE).map(function (r) { return makeRow(r, s); }));
    $('pageInfo').textContent = 'Page ' + (page + 1) + ' of ' + pages + ' (' + plural(list.length, 'row') + ')';
    $('prev').disabled = page === 0;
    $('next').disabled = page >= pages - 1;
    update();
  }

  function selected() { return rows.filter(function (r) { return r.use; }); }
  function output(list) { return JSON.stringify(C.buildImport(list, settings()), null, 2); }

  // Refreshes counts, warnings, preview and buttons without rebuilding the table.
  function update() {
    var sel = selected(), check = C.checkRows(sel), warn = [], ready = sel.length > 0 && $('device').value.trim() !== '';
    $('counts').textContent = sel.length + ' of ' + plural(rows.length, 'alarm') + ' ticked.';
    if (check.duplicates.length) warn.push(plural(check.duplicates.length, 'repeated address').replace('addresss', 'addresses') + ': ' + check.duplicates.slice(0, 5).join(', '));
    if (check.noText) warn.push(plural(check.noText, 'alarm') + ' without text. The address will be used as the alarm name.');
    if (check.oddAddresses.length) warn.push('Addresses with spaces, please check: ' + check.oddAddresses.slice(0, 5).join(', '));
    $('warnings').replaceChildren.apply($('warnings'), warn.map(function (w) {
      var p = document.createElement('p'); p.className = 'warn'; p.textContent = 'Check: ' + w; return p;
    }));
    $('download').disabled = $('copy').disabled = !ready;
    $('preview').textContent = ready ? output(sel.slice(0, 3)) : 'Nothing to show yet.';
    if (rows.length && !$('device').value.trim()) say('outStatus', 'Enter the device name in step 2.', 'bad');
    else if (!pro && sel.length > C.FREE_LIMIT) say('outStatus', 'Free version: the file will contain the first ' + C.FREE_LIMIT + ' of your ' + sel.length + ' ticked alarms. Pro exports all of them.', 'warn');
    else $('outStatus').replaceChildren();
    $('layoutNote').textContent = $('platform').value === 'siemens' && $('layout').value === 'word' ? 'Siemens lists always use one tag per alarm.' : '';
  }

  function finish(verb) {
    var all = selected(), used = C.applyLimit(all, pro);
    var left = all.length - used.length;
    say('outStatus', verb + ' ' + plural(used.length, 'alarm') + '.' + (left ? ' ' + left + ' left out by the free limit.' : ''), left ? 'warn' : 'ok');
  }

  function showPro() {
    $('proState').textContent = pro ? 'Pro is unlocked in this browser. Exports have no limit.' : '';
    $('buyBox').hidden = pro;
  }

  $('file').addEventListener('change', function () {
    var f = this.files[0];
    if (!f) return;
    f.arrayBuffer().then(function (b) { readList(C.decodeBytes(new Uint8Array(b))); })
      .catch(function () { say('readStatus', 'That file could not be read.', 'bad'); });
    this.value = '';
  });
  $('read').addEventListener('click', function () { readList($('paste').value); });
  $('sample').addEventListener('click', function () {
    $('paste').value = SAMPLE;
    $('rules').value = 'e-stop, fire = Critical\nwarning = Low';
    rules = C.parseRules($('rules').value).rules;
    readList(SAMPLE);
  });
  $('rules').addEventListener('input', function () {
    var p = C.parseRules(this.value);
    rules = p.rules;
    if (p.bad.length) say('rulesStatus', 'Not understood: "' + p.bad[0] + '". Use: words = Priority', 'warn'); else $('rulesStatus').replaceChildren();
    render();
  });
  ['device', 'opcServer', 'rootFolder', 'onDelay', 'offDelay'].forEach(function (id) { $(id).addEventListener('input', update); });
  ['platform', 'layout', 'ackMode', 'activeWhen', 'displayPath', 'folderPerTag'].forEach(function (id) { $(id).addEventListener('change', update); });
  $('priority').addEventListener('change', render);
  $('filter').addEventListener('input', function () { page = 0; render(); });
  $('prev').addEventListener('click', function () { page--; render(); });
  $('next').addEventListener('click', function () { page++; render(); });
  $('selAll').addEventListener('click', function () { shown().forEach(function (r) { r.use = true; }); render(); });
  $('selNone').addEventListener('click', function () { shown().forEach(function (r) { r.use = false; }); render(); });
  $('selNoText').addEventListener('click', function () { rows.forEach(function (r) { if (!r.text.trim()) r.use = false; }); render(); });

  $('download').addEventListener('click', function () {
    var url = URL.createObjectURL(new Blob([output(C.applyLimit(selected(), pro))], { type: 'application/json' }));
    var a = document.createElement('a');
    a.href = url; a.download = 'alarm-tags.json';
    document.body.append(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 10000);
    finish('File created with');
  });
  $('copy').addEventListener('click', function () {
    var text = output(C.applyLimit(selected(), pro));
    var fail = function () { say('outStatus', 'Copying was blocked by the browser. Use Download instead.', 'bad'); };
    if (!navigator.clipboard) return fail();
    navigator.clipboard.writeText(text).then(function () { finish('Copied'); }, fail);
  });

  $('unlock').addEventListener('click', function () {
    var key = $('key').value.trim(), btn = this;
    if (!CFG.gumroadProductId) return say('keyStatus', 'Pro is not on sale yet.', 'warn');
    if (!key) return say('keyStatus', 'Enter your license key.', 'warn');
    btn.disabled = true;
    say('keyStatus', 'Checking…');
    fetch('https://api.gumroad.com/v2/licenses/verify', {
      method: 'POST',
      body: new URLSearchParams({ product_id: CFG.gumroadProductId, license_key: key, increment_uses_count: 'false' })
    }).then(function (r) {
      if (!r.ok && r.status !== 404) throw new Error('status ' + r.status);
      return r.json();
    }).then(function (reply) {
      var res = C.readLicenseReply(reply), msg = res.message;
      if (res.ok) {
        pro = true;
        if (!save(key)) msg = 'Pro is unlocked until you close this page. Your browser blocks saving, so keep your key.';
        showPro(); update();
      }
      say('keyStatus', msg, res.ok ? 'ok' : 'bad');
    }).catch(function () {
      say('keyStatus', 'Gumroad could not be reached. Check your connection and try again.', 'bad');
    }).finally(function () { btn.disabled = false; });
  });

  $('price').textContent = CFG.priceUsd;
  if (CFG.checkoutUrl) $('buy').href = CFG.checkoutUrl;
  else {
    $('buy').removeAttribute('href');
    $('buy').setAttribute('aria-disabled', 'true');
    $('buyNote').textContent = 'PLACEHOLDER: checkout is not connected yet.';
  }
  showPro();
  render();
})();
