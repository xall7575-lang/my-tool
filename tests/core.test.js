const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../js/core.js');

const STUDIO = [
  'remark,"CSV-Import-Export"', '0.3',
  'TYPE,SCOPE,NAME,DESCRIPTION,DATATYPE,SPECIFIER,ATTRIBUTES',
  'TAG,,HMI_Alarms,"Alarm words","DINT[4]","","(RADIX := Decimal)"',
  'COMMENT,,HMI_Alarms,"Word zero",,"HMI_Alarms[0]"',
  'COMMENT,,HMI_Alarms,"Pump 1$Nfailed, stopped",,"HMI_Alarms[0].0"',
  'COMMENT,,HMI_Alarms,"Say $QHi$Q for $$5",,"HMI_Alarms[0].31"',
  'TAG,MainProgram,Door_Open,"Door open","BOOL","",""',
  'TAG,,Flags,"","BOOL[32]","",""',
  'COMMENT,,Flags,"Flag three",,"Flags[3]"',
  'TAG,,Motor1,"","MotorUDT","",""',
  'COMMENT,,Motor1,"Fault",,"Motor1.Fault"',
  'COMMENT,,Motor1,"Word bit",,"Motor1.Sts.4"',
  'ALIAS,,HighTemp,"High temp",,"HMI_Alarms[1].2",""',
  'ALIAS,MainProgram,LocalAlias,"x",,"Words.2",""'
].join('\r\n');

test('reads a Studio 5000 tag CSV', () => {
  const r = C.parseInput(STUDIO);
  assert.equal(r.format, 'studio');
  assert.deepEqual(r.rows.map(x => x.address), ['HMI_Alarms[0].0', 'HMI_Alarms[0].31', 'Program:MainProgram.Door_Open', 'Flags[3]', 'Motor1.Sts.4', 'HMI_Alarms[1].2']);
  assert.equal(r.rows[0].text, 'Pump 1 failed, stopped');
  assert.equal(r.rows[0].wordType, 'DINT');
  assert.equal(r.rows[1].text, 'Say "Hi" for $5');
  assert.equal(r.rows[4].wordType, '');
  assert.deepEqual(r.skipped, { nonAlarmTags: 4, membersOfUnknownType: 1, programAliases: 1, otherAliases: 0 });
});

test('aliases to bits and BOOL array elements are kept, the rest are counted', () => {
  const r = C.parseInput([
    'TYPE,SCOPE,NAME,DESCRIPTION,DATATYPE,SPECIFIER,ATTRIBUTES',
    'ALIAS,,Guard,"Guard open",,"Flags[33]",""', 'ALIAS,,WordBit,"",,"Small.2",""',
    'ALIAS,,DoorAlias,"Door",,"Door",""', 'ALIAS,,Speed,"Speed",,"Values[1]",""', 'ALIAS,,Part,"Part",,"Motor.Fault",""',
    'ALIAS,Main,Local,"Local",,"Door",""',
    'TAG,,Flags,"","BOOL[64]","",""', 'TAG,,Small,"","INT","",""', 'TAG,,Door,"Door open","BOOL","",""', 'TAG,,Values,"","DINT[4]","",""'
  ].join('\n'));
  assert.deepEqual(r.rows.map(x => [x.address, x.text]), [['Flags[33]', 'Guard open'], ['Small.2', 'WordBit'], ['Door', 'Door open']]);
  assert.equal(r.skipped.otherAliases, 3);
  assert.equal(r.skipped.programAliases, 1);
  const tags = C.buildImport(r.rows, { layout: 'word' }).tags;
  assert.deepEqual(tags.map(t => [t.opcItemPath, t.dataType]), [['ns=1;s=[PLC]Flags[1]', 'Int4'], ['ns=1;s=[PLC]Small', 'Int2'], ['ns=1;s=[PLC]Door', 'Boolean']]);
});

test('reads a plain semicolon list without a header', () => {
  const r = C.parseInput('M610.0;LIFT ERROR\nM610.1;LIMIT, UPPER\n;orphan\n');
  assert.deepEqual(r.rows, [{ address: 'M610.0', text: 'LIFT ERROR' }, { address: 'M610.1', text: 'LIMIT, UPPER' }]);
  assert.equal(r.skipped.missingAddress, 1);
});

test('reads a spreadsheet paste with headers in any order', () => {
  const r = C.parseInput('Description\tPriority\tArea\tTag\nLow oil\thigh\tHall A\tAlm.3\nX\turgent\t\tAlm.4');
  assert.equal(r.format, 'table');
  assert.deepEqual(r.rows[0], { address: 'Alm.3', text: 'Low oil', folder: 'Hall A', priority: 'High' });
  assert.equal(r.rows[1].priority, undefined);
  assert.equal(r.skipped.unknownPriority, 1);
});

test('handles quoted cells with line breaks and doubled quotes', () => {
  assert.deepEqual(C.parseDelimited('a,"b ""c""\nd"\r\ne,f', ','), [['a', 'b "c"\nd'], ['e', 'f']]);
});

test('decodes UTF-16 and Windows-1252 files', () => {
  assert.equal(C.decodeBytes(Uint8Array.from([0xff, 0xfe, 0x41, 0])), 'A');
  assert.equal(C.decodeBytes(Uint8Array.from([0x54, 0xfc, 0x72])), 'Tür');
});

test('one tag per alarm', () => {
  const out = C.buildImport([{ address: 'HMI_Alarms[3].5', text: 'Conveyor 1/2: jam' }], { device: 'Line1', priority: 'High', ackMode: 'Auto', onDelay: 2 });
  assert.deepEqual(out, { tags: [{
    name: 'HMI_Alarms_3_5', tagType: 'AtomicTag', valueSource: 'opc', opcServer: 'Ignition OPC UA Server',
    opcItemPath: 'ns=1;s=[Line1]HMI_Alarms[3].5', dataType: 'Boolean',
    alarms: [{ name: 'Conveyor 1_2_ jam', label: 'Conveyor 1/2: jam', mode: 'Equality', setpointA: 1, priority: 'High', ackMode: 'Auto', timeOnDelaySeconds: 2 }]
  }] });
});

test('one tag per word groups bits and keeps alarm names unique', () => {
  const out = C.buildImport([
    { address: 'A[0].0', text: 'Fault' }, { address: 'A[0].31', text: 'Fault' }, { address: 'A[1].2', text: 'x' }, { address: 'Door', text: 'Door' }
  ], { layout: 'word', activeWhen: 0 });
  assert.deepEqual(out.tags.map(t => t.name), ['A_0', 'A_1', 'Door']);
  assert.equal(out.tags[0].opcItemPath, 'ns=1;s=[PLC]A[0]');
  assert.equal(out.tags[0].dataType, 'Int4');
  assert.deepEqual(out.tags[0].alarms.map(a => [a.name, a.bitPosition, a.bitOnZero]), [['Fault', 0, true], ['Fault_2', 31, true]]);
  assert.equal(out.tags[2].alarms[0].setpointA, 0);
});

test('word size follows the PLC type', () => {
  const type = (address, wordType) => C.buildImport([{ address, wordType, text: 'x' }], { layout: 'word' }).tags[0].dataType;
  assert.equal(type('A.1', 'INT'), 'Int2');
  assert.equal(type('A.1', 'SINT'), 'Int1');
  assert.equal(type('A.1', 'LINT'), 'Int8');
  assert.equal(type('A.40'), 'Int8');
});

test('nested folders are reused and names never clash', () => {
  const out = C.buildImport([
    { address: 'x', text: 'a', folder: 'Hall/North' }, { address: 'X', text: 'b', folder: 'hall/North' }
  ], { rootFolder: 'Alarms' });
  const north = out.tags[0].tags[0].tags[0];
  assert.deepEqual([out.tags[0].name, out.tags[0].tags.length, north.name], ['Alarms', 1, 'North']);
  assert.deepEqual(north.tags.map(t => t.name), ['x', 'X_2']);
});

// Mapping table: Ignition 8.1 manual, "Connecting to Logix", Driver Implementation.
test('BOOL array elements use the word and bit form of the Logix driver', () => {
  const want = { 'boolTag[0]': 'boolTag[0].0', 'boolTag[31]': 'boolTag[0].31', 'boolTag[32]': 'boolTag[1].0', 'boolTag[63]': 'boolTag[1].31' };
  Object.keys(want).forEach(a => assert.equal(C.logixAddress(a), want[a]));
  assert.equal(C.logixAddress('HMI_Alarms[3].5'), 'HMI_Alarms[3].5');
  assert.equal(C.logixAddress('Door'), 'Door');
  assert.equal(C.opcPath('[PLC]Flags[1]', { device: 'A' }), 'ns=1;s=[PLC]Flags[1]');
});

test('BOOL arrays from a Studio 5000 file convert in both layouts', () => {
  const rows = C.parseInput(STUDIO.replace('BOOL[32]', 'BOOL[64]').replace('Flags[3]', 'Flags[35]')).rows.filter(r => r.address.startsWith('Flags'));
  const one = C.buildImport(rows, {}).tags[0];
  assert.deepEqual([one.name, one.opcItemPath, one.dataType], ['Flags_35', 'ns=1;s=[PLC]Flags[1].3', 'Boolean']);
  const word = C.buildImport(rows.concat({ address: 'HMI_Alarms[3].5', text: 'x' }), { layout: 'word' }).tags;
  assert.deepEqual(word.map(t => [t.opcItemPath, t.dataType, t.alarms[0].bitPosition]),
    [['ns=1;s=[PLC]Flags[1]', 'Int4', 3], ['ns=1;s=[PLC]HMI_Alarms[3]', 'Int4', 5]]);
});

test('Siemens addresses use the S7 driver style', () => {
  assert.equal(C.siemensAddress('M610.0'), 'MX610.0');
  assert.equal(C.siemensAddress('DB5.DBX10.3'), 'DB5,X10.3');
  assert.equal(C.siemensAddress('DB5,X10.3'), 'DB5,X10.3');
  assert.equal(C.opcPath('[Other]Tag.1', { device: 'A' }), 'ns=1;s=[Other]Tag.1');
});

test('priority: own value, then first matching rule, then default', () => {
  const p = C.parseRules('fire, e-stop = critical\nwarning = Low\nnonsense');
  assert.deepEqual(p.bad, ['nonsense']);
  const s = { rules: p.rules, priority: 'Medium' };
  assert.equal(C.priorityFor({ text: 'E-Stop pressed' }, s), 'Critical');
  assert.equal(C.priorityFor({ text: 'E-Stop', priority: 'Low' }, s), 'Low');
  assert.equal(C.priorityFor({ text: 'other' }, s), 'Medium');
});

test('names are always legal', () => {
  assert.equal(C.safeName('  -[a].b/c{}'), '_a_b_c');
  assert.equal(C.safeName('???'), 'Alarm');
});

test('row checks', () => {
  const r = C.checkRows([{ address: 'A.1', text: '' }, { address: 'a.1', text: 'x' }, { address: 'two words', text: 'y' }]);
  assert.deepEqual(r, { duplicates: ['a.1'], noText: 1, oddAddresses: ['two words'] });
});

test('free limit and license replies', () => {
  const rows = Array.from({ length: 60 }, (_, i) => ({ address: 'A.' + i }));
  assert.equal(C.applyLimit(rows, false).length, C.FREE_LIMIT);
  assert.equal(C.applyLimit(rows, true).length, 60);
  assert.equal(C.readLicenseReply({ success: false }).ok, false);
  assert.equal(C.readLicenseReply({ success: true, purchase: { refunded: true } }).ok, false);
  assert.equal(C.readLicenseReply({ success: true, purchase: { refunded: false, disputed: false } }).ok, true);
});
