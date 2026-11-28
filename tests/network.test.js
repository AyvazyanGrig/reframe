import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {emptyNetwork, proxyConfig, applyRoute, releaseRoute, inspectRoute, probeRoute, PROBE_URL} from '../network.js';
function mockAPI() {
  const state = {permitted: true, control: 'controllable_by_this_extension', value: {mode: 'system'}, clears: 0};
  const api = {permissions: {contains: async () => state.permitted}, proxy: {settings: {
    get: async () => ({levelOfControl: state.control, value: structuredClone(state.value)}),
    set: async ({value}) => {state.value = structuredClone(value); state.control = 'controlled_by_this_extension';},
    clear: async () => {state.value = {mode: 'system'}; state.control = 'controllable_by_this_extension'; state.clears++;}
  }}};
  return {state, api};
}
test('PAC uses fixed loopback SOCKS5 and has no public direct fallback', () => {
  const config = proxyConfig(1080);
  assert.equal(config.pacScript.mandatory, true);
  const ctx = vm.createContext({}); vm.runInContext(config.pacScript.data, ctx);
  for (const host of ['google.com', 'www.youtube.com', 'chatgpt.com', 'localhost.evil.example', '127.0.0.2']) {
    assert.equal(ctx.FindProxyForURL('https://' + host, host), 'SOCKS5 127.0.0.1:1080');
  }
  for (const host of ['localhost', '127.0.0.1', '::1', '[::1]']) assert.equal(ctx.FindProxyForURL('http://' + host, host), 'DIRECT');
});
test('invalid ports and PAC injection are rejected', () => {
  for (const port of [0, -1, 65536, 1.5, '1080', '1080; DIRECT', null]) assert.throws(() => proxyConfig(port));
});
test('the default state never requires or enables a proxy', () => {
  assert.equal(emptyNetwork().required, false);
});
test('foreign proxy control and missing permission prevent changes', async () => {
  const {state, api} = mockAPI(); state.permitted = false;
  await assert.rejects(applyRoute(1080, api));
  state.permitted = true; state.control = 'controlled_by_other_extensions';
  await assert.rejects(applyRoute(1080, api));
  state.control = 'not_controllable'; await assert.rejects(applyRoute(1080, api));
  assert.equal(state.value.mode, 'system');
});
test('a configured route is distinguished from unverified connectivity', async () => {
  const {api} = mockAPI(); const network = {...emptyNetwork(), required: true};
  assert.equal((await inspectRoute(network, api)).active, false);
  await applyRoute(1080, api);
  assert.equal((await inspectRoute(network, api)).active, true);
  assert.equal(network.lastCheck, null);
});
test('probe requests no personal payload, uses a timeout and validates the effective route twice', async () => {
  const {api} = mockAPI(); const network = {...emptyNetwork(), required: true}; await applyRoute(1080, api);
  let called = 0;
  const result = await probeRoute(network, api, async (url, options) => {
    called++; assert.equal(url, PROBE_URL); assert.equal(options.method, 'HEAD');
    assert.equal(options.credentials, 'omit'); assert.equal(options.cache, 'no-store');
    assert.equal(options.redirect, 'error'); assert.ok(options.signal instanceof AbortSignal);
    assert.equal(options.body, undefined);
    return {status: 200, type: 'basic'};
  });
  assert.equal(called, 1); assert.equal(result.ok, true);
  assert.equal(Object.hasOwn(result, 'nymVerified'), false);
});
test('no probe is sent when proxy ownership, permission or exact PAC differs', async () => {
  const {state, api} = mockAPI(); const network = {...emptyNetwork(), required: true};
  let calls = 0; const fetcher = async () => {calls++; return {status: 200};};
  await assert.rejects(probeRoute(network, api, fetcher));
  await applyRoute(1080, api); state.value.pacScript.data += '\n';
  await assert.rejects(probeRoute(network, api, fetcher));
  await applyRoute(1080, api); state.permitted = false;
  await assert.rejects(probeRoute(network, api, fetcher));
  assert.equal(calls, 0);
});
test('network failure and route replacement during a probe fail the check', async () => {
  const {state, api} = mockAPI(); const network = {...emptyNetwork(), required: true}; await applyRoute(1080, api);
  await assert.rejects(probeRoute(network, api, async () => {throw new Error('offline');}));
  await assert.rejects(probeRoute(network, api, async () => {state.control = 'controlled_by_other_extensions'; return {status: 200};}));
});
test('disconnect clears only this extension setting and never sets direct mode', async () => {
  const {state, api} = mockAPI(); await applyRoute(1080, api); await releaseRoute(api);
  assert.equal(state.clears, 1); assert.equal(state.value.mode, 'system');
  state.permitted = false; await releaseRoute(api); assert.equal(state.clears, 1);
});
