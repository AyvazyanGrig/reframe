import test from 'node:test';
import assert from 'node:assert/strict';
import {initialState, buildPlan, dayKey, normalizeConfig} from '../core.js';

let db = {}, messageHandler, alarmHandler, failTabs = false, opened = [];
let permitted = false, route = null, control = 'controllable_by_this_extension', networkFails = false, probes = 0;
globalThis.fetch = async () => {probes++; if (networkFails) throw new Error('offline'); return {status: 200, type: 'basic'};};
const clone = value => structuredClone(value);
globalThis.chrome = {
  permissions: {contains: async () => permitted, onRemoved: {addListener() {}}},
  proxy: {settings: {
    get: async () => ({levelOfControl: control, value: clone(route)}),
    set: async ({value}) => {route = clone(value); control = 'controlled_by_this_extension';},
    clear: async () => {route = null; control = 'controllable_by_this_extension';}
  }},
  storage: {local: {get: async () => clone(db), set: async data => { db = clone(data); }}},
  action: {setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {}, onClicked: {addListener() {}}},
  alarms: {get: async () => ({name: 'reframe-schedule'}), create: async () => {}, onAlarm: {addListener(fn) {alarmHandler = fn;}}},
  windows: {getAll: async () => [{id: 1}]},
  tabs: {create: async options => { if (failTabs) throw new Error('no browser'); opened.push(options); return {id: opened.length}; }},
  runtime: {id: 'test-extension', getURL: path => `chrome-extension://test-extension/${path}`,
    onMessage: {addListener(fn) {messageHandler = fn;}}, onInstalled: {addListener() {}}, onStartup: {addListener() {}}, openOptionsPage: async () => {}}
};
await import('../background.js');
function message(type, fields = {}) {
  return new Promise(resolve => {
    messageHandler({type, ...fields}, {id: 'test-extension', url: 'chrome-extension://test-extension/dashboard.html'}, resolve);
  });
}
function reset() {
  db = {reframe: initialState()}; opened = []; failTabs = false;
  permitted = false; route = null; control = 'controllable_by_this_extension'; networkFails = false; probes = 0;
}
test('installation defaults never open a search', async () => {
  reset();
  const result = await message('GET_STATE');
  assert.equal(result.state.config.autoEnabled, false);
  alarmHandler({name: 'reframe-schedule'});
  await message('GET_STATE');
  assert.equal(opened.length, 0);
});
test('concurrent manual clicks reserve once, including across saves', async () => {
  reset();
  const saved = await message('SAVE_CONFIG', {config: {topics: ['խոհանոց']}});
  const task = buildPlan(saved.state.config)[0];
  const results = await Promise.all([message('RUN_TASK', {taskId: task.id}), message('RUN_TASK', {taskId: task.id})]);
  assert.equal(results.filter(r => r.ok).length, 1); assert.equal(opened.length, 1);
  assert.equal(db.reframe.events[0].status, 'opened');
  const next = await message('SAVE_CONFIG', {config: {topics: ['այլ թեմա']}});
  const retry = await message('RUN_TASK', {taskId: buildPlan(next.state.config)[0].id});
  assert.equal(retry.ok, false); assert.equal(opened.length, 1);
});
test('failed tab opening is recorded and not automatically retried', async () => {
  reset(); failTabs = true;
  const saved = await message('SAVE_CONFIG', {config: {topics: ['արվեստ']}});
  const task = buildPlan(saved.state.config)[0];
  await message('RUN_TASK', {taskId: task.id});
  assert.equal(db.reframe.events[0].status, 'failed');
  assert.equal((await message('RUN_TASK', {taskId: task.id})).ok, false);
  assert.equal(db.reframe.events.length, 1);
});
test('automatic alarm opens one inactive tab and survives a second tick', async t => {
  t.mock.timers.enable({apis: ['Date'], now: new Date('2026-11-29T12:30:00').getTime()});
  reset();
  const now = new Date();
  db.reframe.config = normalizeConfig({topics: ['արվեստ'], dailyLimit: 1, gradual: false,
    start: '12:00', end: '13:00', autoEnabled: true,
    enabledAt: new Date(now.getTime() - 86400000).toISOString(), startedOn: dayKey(now)});
  alarmHandler({name: 'reframe-schedule'}); await message('GET_STATE');
  assert.equal(opened.length, 1); assert.equal(opened[0].active, false);
  alarmHandler({name: 'reframe-schedule'}); await message('GET_STATE');
  assert.equal(opened.length, 1);
});
test('pause blocks future automation; imported backups cannot turn it on', async () => {
  reset();
  await message('SAVE_CONFIG', {config: {topics: ['արվեստ'], autoEnabled: true}});
  assert.equal(db.reframe.config.autoEnabled, true);
  await message('PAUSE'); assert.equal(db.reframe.config.autoEnabled, false);
  await message('IMPORT', {data: {version: 1, config: {topics: ['լուսանկար'], autoEnabled: true}}});
  assert.equal(db.reframe.config.autoEnabled, false);
});
test('messages from web pages cannot invoke extension operations', () => {
  let replied = false;
  const result = messageHandler({type: 'RESET'}, {id: 'elsewhere', url: 'https://evil.example'}, () => {replied = true;});
  assert.equal(result, false); assert.equal(replied, false);
});
test('Nym connection applies real browser routing, verifies HTTPS, and guards AI launches', async () => {
  reset(); permitted = true;
  const result = await message('NYM_CONNECT', {port: 1080});
  assert.equal(result.ok, true); assert.equal(route.mode, 'pac_script');
  assert.equal(db.reframe.network.required, true); assert.equal(probes, 1);
  assert.equal(result.state.routeStatus.active, true);
  await message('OPEN_AI'); assert.equal(opened.length, 1); assert.equal(probes, 2);
  networkFails = true;
  const failed = await message('OPEN_AI');
  assert.equal(failed.ok, false); assert.equal(opened.length, 1);
  assert.equal(db.reframe.config.autoEnabled, false);
});
test('failed Nym check keeps proxy requirement and blocks direct search launches', async () => {
  reset(); permitted = true; networkFails = true;
  const saved = await message('SAVE_CONFIG', {config: {topics: ['լուսանկար']}});
  const connected = await message('NYM_CONNECT', {port: 1080});
  assert.equal(connected.ok, false); assert.equal(db.reframe.network.required, true);
  assert.equal(db.reframe.network.lastCheck.ok, false); assert.equal(route.mode, 'pac_script');
  const result = await message('RUN_TASK', {taskId: buildPlan(saved.state.config)[0].id});
  assert.equal(result.ok, false); assert.equal(opened.length, 0); assert.equal(db.reframe.events.length, 0);
});
test('removing route control prevents probes and launches; disconnect restores underlying proxy and pauses', async () => {
  reset(); permitted = true; await message('NYM_CONNECT', {port: 1080});
  control = 'controlled_by_other_extensions'; const count = probes;
  assert.equal((await message('OPEN_AI')).ok, false); assert.equal(probes, count); assert.equal(opened.length, 0);
  await message('NYM_DISCONNECT'); assert.equal(route, null); assert.equal(db.reframe.network.required, false);
  assert.equal(db.reframe.config.autoEnabled, false);
});
test('reset releases the installed route; backups cannot activate a route', async () => {
  reset(); permitted = true; await message('NYM_CONNECT', {port: 1080});
  await message('RESET'); assert.equal(route, null);
  await message('IMPORT', {data: {version: 1, config: {topics: ['լուսանկար']}, network: {required: true, port: 1080}}});
  assert.equal(db.reframe.network?.required || false, false); assert.equal(route, null);
});
