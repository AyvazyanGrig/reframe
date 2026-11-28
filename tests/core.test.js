import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeConfig, dailyLimit, buildPlan, dueTask, initialState, dayKey, searchURL,
  normalizeObservation, importedData, profilePrompt, dailyPrompt, validDay} from '../core.js';
const at = time => new Date(`2026-11-29T${time}:00`);
const config = extra => normalizeConfig({topics: ['այգեգործություն', 'լուսանկարչություն'], startedOn: '2026-11-29', ...extra});
test('settings deduplicate topics, bound sizes, and reject invalid time windows', () => {
  const c = config({topics: '  Լուսանկար\nլուսանկար,խոհանոց', role: 'x'.repeat(1000), dailyLimit: 999});
  assert.deepEqual(c.topics, ['Լուսանկար', 'խոհանոց']);
  assert.equal(c.role.length, 240); assert.equal(c.dailyLimit, 6);
  assert.throws(() => config({start: '23:30', end: '01:00'}));
  assert.throws(() => config({start: '10:00', end: '10:30'}));
  assert.equal(config({provider: '__proto__'}).provider, 'chatgpt');
});
test('invalid calendar days cannot shift gradual scheduling', () => {
  assert.equal(validDay('2026-02-30'), false);
  assert.equal(validDay('2026-11-29'), true);
});
test('gradual mode enforces 1, then 2, then selected daily maximum', () => {
  const c = config({dailyLimit: 6});
  for (const [day, expected] of [['2026-11-29', 1], ['2026-12-01', 1], ['2026-12-02', 2], ['2026-12-05', 2], ['2026-12-06', 6]]) {
    assert.equal(dailyLimit(c, new Date(`${day}T12:00:00`)), expected);
  }
  assert.equal(dailyLimit(config({gradual: false, dailyLimit: 6}), at('12:00')), 6);
});
test('plans are deterministic, spaced, bounded, and respect enabled services', () => {
  const c = config({dailyLimit: 6, gradual: false, google: false});
  const plan = buildPlan(c, at('12:00'));
  assert.equal(plan.length, 6); assert.equal(new Set(plan.map(t => t.id)).size, 6);
  assert.deepEqual(plan, buildPlan(c, at('16:00')));
  assert.ok(plan.every(t => t.service === 'youtube'));
  assert.ok(plan.every(t => new Date(t.scheduledAt).getHours() >= 10 && new Date(t.scheduledAt).getHours() < 20));
  assert.equal(buildPlan(config({topics: []}), at('12:00')).length, 0);
});
test('untrusted text remains encoded inside a fixed HTTPS search origin', () => {
  for (const service of ['google', 'youtube']) {
    const query = 'javascript:alert(1)&redirect=https://evil.example/#<script>';
    const url = new URL(searchURL(service, query));
    assert.equal(url.protocol, 'https:');
    assert.equal(url.hostname, service === 'google' ? 'www.google.com' : 'www.youtube.com');
    assert.equal(url.searchParams.get(service === 'google' ? 'q' : 'search_query'), query);
  }
  assert.throws(() => searchURL('evil', 'q'));
});
test('automation is off by default and needs an explicit activation timestamp', () => {
  assert.equal(initialState().config.autoEnabled, false);
  const state = {...initialState(), config: config()};
  assert.equal(dueTask(state, at('15:02')), null);
  state.config.autoEnabled = true;
  assert.equal(dueTask(state, at('15:02')), null);
});
test('only due slots run; missed, pre-activation and already attempted slots do not', () => {
  const state = {...initialState(), config: config({autoEnabled: true, enabledAt: at('10:00').toISOString()})};
  assert.equal(dueTask(state, at('14:59')), null);
  const due = dueTask(state, at('15:04')); assert.ok(due);
  assert.equal(dueTask(state, at('15:10')), null);
  state.config.enabledAt = at('15:01').toISOString(); assert.equal(dueTask(state, at('15:02')), null);
  state.config.enabledAt = at('10:00').toISOString();
  state.events.push({taskId: due.id, day: dayKey(at('15:00')), status: 'launching'});
  assert.equal(dueTask(state, at('15:05')), null);
});
test('daily quota includes failed and pending attempts across profile revisions', () => {
  const state = {...initialState(), config: config({autoEnabled: true, enabledAt: at('10:00').toISOString(), revision: 9})};
  state.events = [{taskId: 'old-revision', day: '2026-11-29', status: 'failed'}];
  assert.equal(dueTask(state, at('15:03')), null);
});
test('observations reject impossible samples', () => {
  assert.throws(() => normalizeObservation({service: 'youtube', total: 10, matches: 11}));
  assert.throws(() => normalizeObservation({service: 'youtube', total: 0, matches: 0}));
  assert.throws(() => normalizeObservation({service: 'unknown', total: 10, matches: 2}));
  assert.equal(normalizeObservation({service: 'youtube', total: 10, matches: 3}, at('12:00')).matches, 3);
});
test('import disables automation and preserves local quota and event history', () => {
  const state = initialState();
  state.events.push({day: '2026-11-29', taskId: 'used', status: 'opened'});
  const imported = importedData({version: 1, config: config({autoEnabled: true, enabledAt: at('10:00').toISOString()}), events: []}, state, at('12:00'));
  assert.equal(imported.config.autoEnabled, false); assert.equal(imported.config.enabledAt, null);
  assert.deepEqual(imported.events, state.events);
  assert.equal(imported.config.revision, state.config.revision + 1);
  assert.throws(() => importedData({version: 2, config: {}}, state));
});
test('AI drafts use only the user-selected context, with no default biography', () => {
  const c = config({role: 'ճարտարապետ'});
  assert.match(profilePrompt(c), /ճարտարապետ/);
  assert.ok(c.topics.some(t => dailyPrompt(c, at('12:00')).includes(t)));
  assert.equal(dailyPrompt(config({topics: []})), '');
});
