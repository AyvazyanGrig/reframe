// Browser routing adapter. It does not install, start or authenticate Nym.
export const PROBE_URL = 'https://nym.com/robots.txt';
export const NETWORK_PERMISSIONS = {permissions: ['proxy'], origins: ['https://nym.com/*']};
export const emptyNetwork = () => ({required: false, port: 1080, lastCheck: null});
export function proxyConfig(port) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('SOCKS5 պորտը պետք է լինի 1–65535 ամբողջ թիվ։');
  return {mode: 'pac_script', pacScript: {mandatory: true, data:
    'function FindProxyForURL(url, host) {\n' +
    '  if (host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "::1") return "DIRECT";\n' +
    `  return "SOCKS5 127.0.0.1:${port}";\n}`}};
}
export async function inspectRoute(network, api = chrome) {
  if (!network?.required) return {active: false, reason: 'Երթուղին անջատված է։'};
  if (!await api.permissions.contains(NETWORK_PERMISSIONS)) return {active: false, reason: 'Proxy-ի թույլտվությունը բացակայում է։'};
  const setting = await api.proxy.settings.get({incognito: false});
  const expected = proxyConfig(network.port);
  const active = setting.levelOfControl === 'controlled_by_this_extension'
    && setting.value?.mode === expected.mode && setting.value?.pacScript?.mandatory === true
    && setting.value?.pacScript?.data === expected.pacScript.data;
  return {active, reason: active ? 'Chrome-ի SOCKS5 երթուղին կիրառված է։' : 'Երթուղին չի կիրառվել կամ կառավարվում է այլ կարգավորմամբ։'};
}
export async function applyRoute(port, api = chrome) {
  const value = proxyConfig(port);
  if (!await api.permissions.contains(NETWORK_PERMISSIONS)) throw new Error('Նախ թույլատրի proxy կարգավորումը։');
  const current = await api.proxy.settings.get({incognito: false});
  if (!['controllable_by_this_extension', 'controlled_by_this_extension'].includes(current.levelOfControl)) {
    throw new Error('Proxy-ն կառավարվում է այլ ընդլայնմամբ կամ կազմակերպության կանոնով։');
  }
  await api.proxy.settings.set({value, scope: 'regular'});
}
export async function releaseRoute(api = chrome) {
  if (await api.permissions.contains({permissions: ['proxy']})) await api.proxy.settings.clear({scope: 'regular'});
}
export async function probeRoute(network, api = chrome, fetcher = fetch) {
  const before = await inspectRoute(network, api);
  if (!before.active) throw new Error(before.reason);
  let response;
  try {
    response = await fetcher(PROBE_URL, {method: 'HEAD', credentials: 'omit', cache: 'no-store',
      redirect: 'error', signal: AbortSignal.timeout(15000)});
  } catch {
    throw new Error('SOCKS5-ով HTTPS կապը չհաստատվեց։ Ստուգիր տեղային Nym հաճախորդը և պորտը։');
  }
  if (!response.status || response.type === 'opaque') throw new Error('HTTPS ստուգումը պատասխան չստացավ։');
  const after = await inspectRoute(network, api);
  if (!after.active) throw new Error(after.reason);
  return {at: new Date().toISOString(), ok: true, httpStatus: response.status};
}
