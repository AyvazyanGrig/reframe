import {SERVICES, buildPlan, dailyLimit, attemptsToday, profilePrompt, dailyPrompt, dayKey} from './core.js';
import {NETWORK_PERMISSIONS} from './network.js';
const $ = id => document.getElementById(id);
const names = {google: 'Google', youtube: 'YouTube', chatgpt: 'ChatGPT', claude: 'Claude', gemini: 'Gemini'};
const states = {launching: 'Բացումը չի հաստատվել', opened: 'Բացված է', failed: 'Բացումը չհաջողվեց'};
let current, dirty = false, networkDirty = false;
function notify(text, error = false) {
  $('notice').textContent = text;
  $('notice').classList.toggle('error', error);
  $('notice').hidden = false;
}
async function request(type, fields = {}) {
  let timer;
  const response = await Promise.race([
    chrome.runtime.sendMessage({type, ...fields}),
    new Promise((_, reject) => {timer = setTimeout(() => reject(new Error('Ընդլայնումը չի արձագանքում։ chrome://extensions էջում սեղմիր Reframe-ի Reload-ը և վերաբացիր այս էջը։')), 25000);})
  ]).finally(() => clearTimeout(timer));
  if (!response?.ok) throw new Error(response?.error || 'Չհաջողվեց կապվել ընդլայնման հետ։');
  current = response.state;
  return current;
}
function safe(handler) { return async event => {
  event?.preventDefault();
  try { await handler(event); } catch (error) { notify(error.message, true); }
}; }
function textElement(tag, text, className) {
  const el = document.createElement(tag);
  el.textContent = text;
  if (className) el.className = className;
  return el;
}
function fillForm(config) {
  $('role').value = config.role;
  $('topics').value = config.topics.join('\n');
  for (const key of ['google', 'youtube', 'gradual']) $(key).checked = config[key];
  $('auto-enabled').checked = config.autoEnabled;
  $('daily-limit').value = config.dailyLimit;
  for (const key of ['start', 'end', 'provider']) $(key).value = config[key];
  dirty = false;
  renderSaveState();
}
function renderSaveState() {
  $('save-status').textContent = dirty ? 'Փոփոխված է' : current?.config.topics.length ? 'Պահպանված է' : 'Չի լրացվել';
  $('dirty-note').textContent = dirty ? 'Փոփոխությունները դեռ չեն կիրառվել։' : 'Փոփոխությունները կիրառվում են պահպանելուց հետո։';
}
function render() {
  const c = current.config, now = new Date(), used = attemptsToday(current, now);
  $('topic-count').textContent = c.topics.length;
  $('opened-count').textContent = current.events.filter(e => e.day === dayKey(now) && e.status === 'opened').length;
  $('remaining-count').textContent = c.topics.length ? Math.max(0, dailyLimit(c, now) - used) : 0;
  $('auto-status').textContent = c.autoEnabled ? 'Ավտոմատը՝ միացված' : 'Ավտոմատը՝ անջատված';
  $('auto-dot').classList.toggle('gray', !c.autoEnabled);
  $('pause').disabled = !c.autoEnabled;
  $('today').textContent = now.toLocaleDateString('hy-AM', {day: 'numeric', month: 'long', year: 'numeric'});
  $('timezone').textContent = `Սարքի ժամային գոտի՝ ${Intl.DateTimeFormat().resolvedOptions().timeZone}`;
  $('profile-prompt').value = c.topics.length ? profilePrompt(c) : '';
  $('daily-prompt').value = dailyPrompt(c, now);
  $('open-ai').textContent = `Բացել ${SERVICES[c.provider].name} ↗`;
  renderNetwork();
  document.querySelectorAll('.copy').forEach(b => { b.disabled = !c.topics.length; });
  const list = $('task-list'); list.replaceChildren();
  const plan = buildPlan(c, now);
  if (!plan.length) list.append(textElement('p', 'Ավելացրու թեմաներդ և պահպանիր ընտրությունը։ Այստեղ կհայտնվի օրվա հերթը։', 'empty'));
  for (const task of plan) {
    const event = current.events.find(e => e.taskId === task.id);
    const row = textElement('div', '', 'task');
    row.append(textElement('div', new Date(task.scheduledAt).toLocaleTimeString('hy-AM', {hour: '2-digit', minute: '2-digit', hour12: false}), 'task-time'));
    const content = textElement('div', '', 'task-content');
    const expired = now.getTime() - Date.parse(task.scheduledAt) >= 600000;
    const caption = event ? states[event.status] || states.launching : expired ? 'Ավտոմատ ժամը բաց է թողնված · կարող ես բացել ձեռքով' : 'Հերթում է';
    content.append(textElement('strong', task.query), textElement('small', `${names[task.service]} · ${caption}`));
    const button = textElement('button', event ? states[event.status] || states.launching : 'Բացել ↗', 'button quiet');
    button.type = 'button'; button.disabled = Boolean(event) || used >= dailyLimit(c, now);
    button.addEventListener('click', safe(async () => {
      button.disabled = true;
      try { await request('RUN_TASK', {taskId: task.id}); render(); }
      catch (error) { button.disabled = false; throw error; }
      const result = current.events.find(e => e.taskId === task.id);
      notify(result?.status === 'opened' ? 'Որոնումը բացված է նոր ներդիրում։' : 'Չհաջողվեց բացել որոնումը։ Փորձը գրանցված է։', result?.status !== 'opened');
    }));
    row.append(content, button); list.append(row);
  }
  const observations = $('observation-list'); observations.replaceChildren();
  if (!current.observations.length) {
    const row = document.createElement('tr'), cell = textElement('td', 'Դիտարկումներ դեռ չկան։ Առաջինը գրանցիր փոփոխություններից առաջ։');
    cell.colSpan = 4; row.append(cell); observations.append(row);
  }
  for (const obs of [...current.observations].reverse()) {
    const row = document.createElement('tr');
    for (const value of [new Date(obs.at).toLocaleDateString('hy-AM'), names[obs.service], `${obs.matches} / ${obs.total}`, obs.notes || '—']) row.append(textElement('td', value));
    observations.append(row);
  }
  const events = $('event-list'); events.replaceChildren();
  if (!current.events.length) events.append(textElement('li', 'Որոնումներ դեռ չեն գործարկվել։'));
  for (const event of [...current.events].reverse().slice(0, 30)) {
    events.append(textElement('li', `${new Date(event.at).toLocaleString('hy-AM')} · ${names[event.service]} · ${event.query} · ${states[event.status] || states.launching} · ${event.automatic ? 'ավտոմատ' : 'ձեռքով'}`));
  }
  renderSaveState();
}
function renderNetwork() {
  const network = current.network;
  const active = current.routeStatus?.active === true;
  $('nym-status').textContent = !network?.required ? 'Անջատված է'
    : active ? 'Երթուղին կիրառված է' : 'Երթուղին պետք է ստուգել';
  $('nym-check').disabled = !network?.required;
  $('nym-disconnect').disabled = !network?.required;
  if (!networkDirty) $('nym-port').value = network?.port || 1080;
  const last = network?.lastCheck;
  $('nym-detail').textContent = !network?.required ? 'Երթուղին անջատված է։ Կարող ես աշխատել դիտարկիչի ընթացիկ ցանցով։'
    : `${current.routeStatus?.reason || 'Ընթացիկ երթուղու վիճակը ստուգիր կոճակով։'} ${last ? (last.ok
      ? `Վերջին HTTPS ստուգումը՝ ${new Date(last.at).toLocaleString('hy-AM')}։ Տեղային հաճախորդի Nym/Mixnet ինքնությունը չի հաստատվել։`
      : `Վերջին ստուգումը չհաջողվեց․ ${last.error}`) : 'HTTPS կապը դեռ չի ստուգվել։'}`;
}
async function networkAction(type, fields = {}) {
  $('nym-connect').disabled = true; $('nym-check').disabled = true;
  $('nym-detail').textContent = 'Ստուգվում է… կարող է տևել մինչև 15 վայրկյան։';
  try {
    await request(type, fields); render();
    notify(type === 'NYM_DISCONNECT' ? 'Proxy երթուղին անջատված է, ավտոմատ որոնումները՝ դադարեցված։'
      : 'SOCKS5 երթուղով HTTPS կապը ստուգված է։ Nym/Mixnet ռեժիմը հաստատիր Nym-ի ծրագրում։');
  } catch (error) {
    try { await request('GET_STATE'); render(); } catch {}
    throw error;
  } finally { $('nym-connect').disabled = false; $('nym-check').disabled = !current?.network?.required; }
}
$('nym-connect').addEventListener('click', safe(async () => {
  const port = Number($('nym-port').value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Նշիր հաճախորդի պորտը՝ 1–65535։');
  const granted = await chrome.permissions.request(NETWORK_PERMISSIONS);
  if (!granted) throw new Error('Proxy կարգավորման թույլտվությունը չի տրվել։');
  try { await networkAction('NYM_CONNECT', {port}); }
  finally { networkDirty = false; renderNetwork(); }
}));
$('nym-port').addEventListener('input', () => { networkDirty = true; });
$('nym-check').addEventListener('click', safe(() => networkAction('NYM_CHECK')));
$('nym-disconnect').addEventListener('click', safe(() => networkAction('NYM_DISCONNECT')));
$('profile-form').addEventListener('input', () => { dirty = true; renderSaveState(); });
$('profile-form').addEventListener('submit', safe(async () => {
  await request('SAVE_CONFIG', {config: {
    role: $('role').value, topics: $('topics').value, google: $('google').checked, youtube: $('youtube').checked,
    provider: $('provider').value, dailyLimit: Number($('daily-limit').value), gradual: $('gradual').checked,
    start: $('start').value, end: $('end').value, autoEnabled: $('auto-enabled').checked
  }});
  fillForm(current.config); render(); notify(current.config.autoEnabled ? 'Պահպանված է։ Ավտոմատ որոնումները միացված են նշված ժամերի համար։' : 'Պահպանված է։ Որոնումները կարող ես բացել ձեռքով։');
}));
$('pause').addEventListener('click', safe(async () => {
  await request('PAUSE'); $('auto-enabled').checked = false; render(); notify('Ավտոմատ որոնումները դադարեցված են։');
}));
$('refresh').addEventListener('click', safe(async () => { await request('GET_STATE'); render(); }));
for (const button of document.querySelectorAll('.copy')) button.addEventListener('click', safe(async () => {
  const field = $(button.dataset.copy);
  if (!field.value) return;
  try { await navigator.clipboard.writeText(field.value); }
  catch {
    field.focus(); field.select();
    if (!document.execCommand('copy')) throw new Error('Ավտոմատ պատճենումը հասանելի չէ։ Ընտրիր տեքստը և սեղմիր Ctrl+C։');
  }
  notify('Պատճենված է։ Վերանայիր և ինքդ ուղարկիր AI ծառայությանը։');
}));
$('open-ai').addEventListener('click', safe(async () => { await request('OPEN_AI'); }));
$('observation-form').addEventListener('submit', safe(async () => {
  await request('ADD_OBSERVATION', {observation: {service: $('obs-service').value, total: Number($('obs-total').value), matches: Number($('obs-matches').value), notes: $('obs-notes').value}});
  $('obs-notes').value = ''; render(); notify('Դիտարկումը պահպանված է։');
}));
$('export').addEventListener('click', safe(async () => {
  await request('GET_STATE');
  const blob = new Blob([JSON.stringify(current, null, 2)], {type: 'application/json'});
  const url = URL.createObjectURL(blob), link = document.createElement('a');
  link.href = url; link.download = `reframe-${dayKey()}.json`; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  notify('Պահուստային պատճենը պատրաստ է ներբեռնման։ Այն պարունակում է քո մուտքագրած տվյալները։');
}));
$('import').addEventListener('click', () => $('import-file').click());
$('import-file').addEventListener('change', safe(async event => {
  const file = event.target.files[0]; event.target.value = '';
  if (!file) return;
  if (file.size > 1048576) throw new Error('Պահուստային ֆայլը պետք է լինի մինչև 1 ՄԲ։');
  let data;
  try { data = JSON.parse(await file.text()); } catch { throw new Error('Ֆայլը վավեր JSON չէ։'); }
  if (!confirm('Փոխարինե՞լ ընտրած պրոֆիլն ու դիտարկումները այս ֆայլի տվյալներով։ Ավտոմատ որոնումները կանջատվեն։')) return;
  await request('IMPORT', {data}); fillForm(current.config); render(); notify('Ներմուծված է։ Ավտոմատը անջատված է։ Այս սարքի որոնումների օրագիրը պահպանվել է։');
}));
$('reset').addEventListener('click', safe(async () => {
  if (!confirm('Ջնջե՞լ միայն այս ընդլայնման պրոֆիլն ու օրագիրը։ Google/YouTube/AI ծառայություններում պահված տվյալները չեն ջնջվի։')) return;
  await request('RESET'); fillForm(current.config); render(); notify('Ընդլայնման տեղային տվյալները մաքրված են, ավտոմատը՝ անջատված։');
}));
if (globalThis.chrome?.runtime?.sendMessage) {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.reframe?.newValue) {
      current = changes.reframe.newValue;
      if (!dirty) fillForm(current.config);
      render();
    }
  });
  safe(async () => {
    await request('GET_STATE'); fillForm(current.config); render();
    $('boot-warning').hidden = true; $('save-profile').disabled = false;
  })();
  setInterval(safe(async () => { await request('GET_STATE'); render(); }), 60000);
} else {
  document.querySelectorAll('button,input,select,textarea').forEach(el => { el.disabled = true; });
  notify('Սա Chrome/Edge-ի ընդլայնման էջն է։ Նախ տեղադրիր reframe պանակը՝ README-ի քայլերով։', true);
}
