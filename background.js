import {initialState, normalizeConfig, buildPlan, dailyLimit, attemptsToday, dueTask, dayKey,
  normalizeObservation, importedData} from './core.js';
import {SERVICES} from './core.js';
import {emptyNetwork, proxyConfig, applyRoute, releaseRoute, inspectRoute, probeRoute} from './network.js';

const ALARM = 'reframe-schedule';
let pending = Promise.resolve();
function serial(operation) {
  const result = pending.then(operation);
  pending = result.catch(() => {});
  return result;
}
async function readState() {
  const {reframe} = await chrome.storage.local.get('reframe');
  return reframe || initialState();
}
async function writeState(state) {
  state.events = state.events.slice(-500);
  state.observations = state.observations.slice(-60);
  await chrome.storage.local.set({reframe: state});
}
async function updateBadge(config) {
  await chrome.action.setBadgeText({text: config.autoEnabled ? 'ON' : ''});
  await chrome.action.setBadgeBackgroundColor({color: '#256958'});
}
async function ensureAlarm() {
  if (!await chrome.alarms.get(ALARM)) await chrome.alarms.create(ALARM, {periodInMinutes: 5});
}
async function openTask(state, task, automatic, now = new Date()) {
  if (state.events.some(e => e.taskId === task.id)) throw new Error('Այս որոնումն արդեն գործարկվել է։');
  if (attemptsToday(state, now) >= dailyLimit(state.config, now)) throw new Error('Այսօրվա որոնումների սահմանաչափը սպառվել է։');
  await guardNetwork(state);
  const event = {taskId: task.id, day: dayKey(now), at: now.toISOString(), service: task.service,
    query: task.query, automatic, status: 'launching'};
  state.events.push(event);
  // Persist the reservation before the side effect. A worker restart must not repeat it.
  await writeState(state);
  try {
    const tab = await chrome.tabs.create({url: task.url, active: !automatic});
    event.status = 'opened';
    event.tabId = tab.id;
  } catch {
    event.status = 'failed';
  }
  await writeState(state);
  return state;
}
async function guardNetwork(state) {
  if (!state.network?.required) return;
  try { state.network.lastCheck = await probeRoute(state.network); }
  catch (error) {
    state.network.lastCheck = {at: new Date().toISOString(), ok: false, error: error.message};
    state.config.autoEnabled = false;
    state.config.enabledAt = null;
    await writeState(state);
    await updateBadge(state.config);
    throw new Error(`${error.message} Ավտոմատ որոնումները դադարեցված են։`);
  }
  await writeState(state);
}
async function tick() {
  const state = await readState();
  const task = dueTask(state);
  if (!task) return;
  const windows = await chrome.windows.getAll({windowTypes: ['normal']});
  if (windows.length) await openTask(state, task, true);
}
async function dispatch(message) {
  const state = await readState();
  const now = new Date();
  switch (message.type) {
    case 'GET_STATE': return {...state, routeStatus: await inspectRoute(state.network)};
    case 'NYM_CONNECT': {
      const port = message.port;
      proxyConfig(port);
      // Persist the requirement first: a crash must never silently re-enable direct launches.
      state.network = {...emptyNetwork(), required: true, port};
      await writeState(state);
      try { await applyRoute(port); }
      catch (error) {
        state.network.lastCheck = {at: now.toISOString(), ok: false, error: error.message};
        state.config.autoEnabled = false; state.config.enabledAt = null;
        await writeState(state); await updateBadge(state.config);
        throw error;
      }
      await guardNetwork(state);
      return {...state, routeStatus: await inspectRoute(state.network)};
    }
    case 'NYM_CHECK': {
      if (!state.network?.required) throw new Error('Նախ միացրու SOCKS5 երթուղին։');
      await guardNetwork(state);
      return {...state, routeStatus: await inspectRoute(state.network)};
    }
    case 'NYM_DISCONNECT': {
      await releaseRoute();
      state.network = {...emptyNetwork(), port: state.network?.port || 1080};
      state.config.autoEnabled = false;
      state.config.enabledAt = null;
      await writeState(state);
      await updateBadge(state.config);
      return {...state, routeStatus: await inspectRoute(state.network)};
    }
    case 'OPEN_AI': {
      await guardNetwork(state);
      await chrome.tabs.create({url: SERVICES[state.config.provider].url});
      return state;
    }
    case 'SAVE_CONFIG': {
      const config = normalizeConfig({...message.config,
        revision: state.config.revision + 1,
        startedOn: state.config.startedOn || dayKey(now),
        enabledAt: message.config?.autoEnabled
          ? state.config.autoEnabled && state.config.enabledAt || now.toISOString() : null});
      if (!config.topics.length) throw new Error('Ավելացրու առնվազն մեկ թեմա։');
      if (!config.google && !config.youtube) throw new Error('Ընտրիր Google-ը կամ YouTube-ը։ AI-ի գործիքները երկու դեպքում էլ հասանելի են։');
      state.config = config;
      await writeState(state);
      if (config.autoEnabled) await guardNetwork(state);
      await updateBadge(config);
      await ensureAlarm();
      return state;
    }
    case 'PAUSE': {
      state.config.autoEnabled = false;
      state.config.enabledAt = null;
      await writeState(state);
      await updateBadge(state.config);
      return state;
    }
    case 'RUN_TASK': {
      const task = buildPlan(state.config, now).find(t => t.id === message.taskId);
      if (!task) throw new Error('Հերթը փոխվել է։ Թարմացրու էջը։');
      return openTask(state, task, false, now);
    }
    case 'ADD_OBSERVATION': {
      state.observations.push(normalizeObservation(message.observation, now));
      await writeState(state);
      return state;
    }
    case 'IMPORT': {
      const next = importedData(message.data, state, now);
      await writeState(next);
      await updateBadge(next.config);
      return next;
    }
    case 'RESET': {
      if (state.network?.required) await releaseRoute();
      const next = initialState();
      await writeState(next);
      await updateBadge(next.config);
      return next;
    }
    default: throw new Error('Անհայտ գործողություն։');
  }
}
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL('dashboard.html'))) return false;
  serial(async () => {
    const state = await dispatch(message);
    return {...state, routeStatus: await inspectRoute(state.network)};
  }).then(state => sendResponse({ok: true, state}),
    error => sendResponse({ok: false, error: error.message || 'Գործողությունը չհաջողվեց։'}));
  return true;
});
chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === ALARM) void serial(tick).catch(console.error);
});
chrome.action.onClicked.addListener(() => { void chrome.runtime.openOptionsPage(); });
chrome.runtime.onInstalled.addListener(details => {
  void serial(async () => {
    await ensureAlarm();
    await updateBadge((await readState()).config);
    if (details.reason === 'install') await chrome.runtime.openOptionsPage();
  }).catch(console.error);
});
chrome.runtime.onStartup.addListener(() => { void serial(ensureAlarm).catch(console.error); });
chrome.permissions?.onRemoved?.addListener(() => {
  void serial(async () => {
    const state = await readState();
    if (state.network?.required && !(await inspectRoute(state.network)).active) {
      state.config.autoEnabled = false; state.config.enabledAt = null;
      state.network.lastCheck = {at: new Date().toISOString(), ok: false, error: 'Proxy-ի թույլտվությունը փոխվել է։'};
      await writeState(state); await updateBadge(state.config);
    }
  }).catch(console.error);
});
// Recreate a missing alarm whenever a dormant service worker is restarted.
void serial(ensureAlarm).catch(console.error);
