export const VERSION = 1;
export const SERVICES = Object.freeze({
  chatgpt: {name: 'ChatGPT', url: 'https://chatgpt.com/'},
  claude: {name: 'Claude', url: 'https://claude.ai/'},
  gemini: {name: 'Gemini', url: 'https://gemini.google.com/'}
});
export const DEFAULT_CONFIG = Object.freeze({
  role: '', topics: [], google: true, youtube: true, provider: 'chatgpt',
  dailyLimit: 3, gradual: true, start: '10:00', end: '20:00',
  autoEnabled: false, enabledAt: null, startedOn: null, revision: 0
});
const clean = (value, max = 160) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const bounded = (value, min, max, fallback) => Number.isFinite(Number(value))
  ? Math.max(min, Math.min(max, Math.trunc(Number(value)))) : fallback;
export function dayKey(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}
export function validDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T12:00:00`);
  return !Number.isNaN(date.getTime()) && dayKey(date) === value;
}
export function minutes(time) {
  if (typeof time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return null;
  const [h, m] = time.split(':').map(Number);
  return h * 60 + m;
}
export function normalizeConfig(input = {}) {
  const source = input && typeof input === 'object' ? input : {};
  const items = Array.isArray(source.topics) ? source.topics : typeof source.topics === 'string' ? source.topics.split(/[\n,]+/) : [];
  const seen = new Set();
  const topics = items.map(x => clean(x, 100)).filter(x => {
    const key = x.toLocaleLowerCase();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, 12);
  const start = minutes(source.start) === null ? DEFAULT_CONFIG.start : source.start;
  const end = minutes(source.end) === null ? DEFAULT_CONFIG.end : source.end;
  if (minutes(end) - minutes(start) < 60) throw new Error('Ժամանակահատվածը պետք է լինի առնվազն մեկ ժամ, նույն օրվա սահմաններում։');
  const timestamp = typeof source.enabledAt === 'string' && Number.isFinite(Date.parse(source.enabledAt)) ? source.enabledAt : null;
  return {
    role: clean(source.role, 240), topics,
    google: source.google !== false, youtube: source.youtube !== false,
    provider: Object.hasOwn(SERVICES, source.provider) ? source.provider : 'chatgpt',
    dailyLimit: bounded(source.dailyLimit ?? 3, 1, 6, 3), gradual: source.gradual !== false,
    start, end, autoEnabled: source.autoEnabled === true, enabledAt: timestamp,
    startedOn: validDay(source.startedOn) ? source.startedOn : null,
    revision: bounded(source.revision ?? 0, 0, 1e9, 0)
  };
}
export function initialState() {
  return {version: VERSION, config: {...DEFAULT_CONFIG, topics: []}, events: [], observations: []};
}
function dayNumber(date) { return Math.floor(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000); }
export function dailyLimit(config, now = new Date()) {
  if (!config.gradual || !config.startedOn) return config.dailyLimit;
  const days = Math.max(0, dayNumber(now) - dayNumber(new Date(`${config.startedOn}T12:00:00`)));
  return Math.min(config.dailyLimit, days < 3 ? 1 : days < 7 ? 2 : config.dailyLimit);
}
export function searchURL(service, query) {
  if (!['google', 'youtube'].includes(service)) throw new Error('Անհայտ որոնման ծառայություն։');
  const url = new URL(service === 'google' ? 'https://www.google.com/search' : 'https://www.youtube.com/results');
  url.searchParams.set(service === 'google' ? 'q' : 'search_query', query);
  return url.href;
}
const QUERIES = [t => `${t} գործնական ուղեցույց`, t => `${t} սկսնակների համար`, t => `${t} օրինակներ`, t => `${t} հիմնական սկզբունքներ`, t => `${t} սովորելու նյութեր`, t => `${t} գործնական խորհուրդներ`];
export function buildPlan(config, now = new Date()) {
  const platforms = [config.google && 'google', config.youtube && 'youtube'].filter(Boolean);
  if (!config.topics.length || !platforms.length) return [];
  const count = dailyLimit(config, now);
  const day = dayNumber(now);
  return Array.from({length: count}, (_, i) => {
    const topic = config.topics[(day + i) % config.topics.length];
    const service = platforms[(day + i) % platforms.length];
    const query = QUERIES[(day + i) % QUERIES.length](topic);
    const minute = minutes(config.start) + Math.floor((minutes(config.end) - minutes(config.start)) * (i + 0.5) / count);
    const scheduled = new Date(now);
    scheduled.setHours(Math.floor(minute / 60), minute % 60, 0, 0);
    return {id: `${dayKey(now)}:${config.revision}:${i}`, day: dayKey(now), topic, service, query,
      url: searchURL(service, query), scheduledAt: scheduled.toISOString()};
  });
}
export function attemptsToday(state, now = new Date()) {
  return state.events.filter(e => e.day === dayKey(now)).length;
}
export function dueTask(state, now = new Date()) {
  const c = state.config;
  if (!c.autoEnabled || !c.enabledAt || !c.topics.length || now.getTime() < Date.parse(c.enabledAt)) return null;
  const minute = now.getHours() * 60 + now.getMinutes();
  if (minute < minutes(c.start) || minute >= minutes(c.end) || attemptsToday(state, now) >= dailyLimit(c, now)) return null;
  return buildPlan(c, now).find(task => {
    const due = Date.parse(task.scheduledAt);
    return due >= Date.parse(c.enabledAt) && now.getTime() >= due && now.getTime() - due < 10 * 60000
      && !state.events.some(event => event.taskId === task.id);
  }) || null;
}
export function profilePrompt(config) {
  return `Պատասխաններիդ անհատականացման համար ուզում եմ կիրառել այս պրոֆիլը։\n${config.role ? `Նախընտրելի աշխատանքային համատեքստ՝ ${config.role}։\n` : ''}Հետաքրքրություններ և թեմաներ, որոնք ուզում եմ առաջնահերթ դարձնել՝ ${config.topics.join(', ')}։\nՆախկին առանձին հարցերս ինքնաբերաբար մի համարիր իմ մասնագիտության, ինքնության կամ մշտական հետաքրքրությունների ապացույց։ Եթե հին ենթադրությունները հակասում են այս նախընտրություններին, խնդրում եմ վերանայել դրանք և անհրաժեշտության դեպքում ճշտել ինձնից։\nՆշիր՝ ինչն է հնարավոր կիրառել այս զրույցում, և ինչն է պահանջում հիշողության կարգավորումների փոփոխություն։`;
}
export function dailyPrompt(config, now = new Date()) {
  if (!config.topics.length) return '';
  const topic = config.topics[dayNumber(now) % config.topics.length];
  const requests = [
    `Կազմիր «${topic}» թեմայով մեկշաբաթյա ուսուցման ծրագիր՝ կարճ գործնական առաջադրանքներով։`,
    `Բացատրիր «${topic}» թեմայի հինգ կարևոր գաղափար՝ կոնկրետ օրինակներով։`,
    `Առաջարկիր երեք փոքր նախագիծ «${topic}» թեմայով և բացատրիր՝ ինչ կսովորեմ յուրաքանչյուրից։`,
    `Օգնիր համեմատել «${topic}» թեմայի սկսնակների համար կիրառելի մոտեցումները։`
  ];
  return `${config.role ? `Իմ նախընտրելի աշխատանքային համատեքստը՝ ${config.role}։\n` : ''}${requests[dayNumber(now) % requests.length]}`;
}
export function normalizeObservation(input, now = new Date()) {
  if (!input || !['google', 'youtube', ...Object.keys(SERVICES)].includes(input.service)) throw new Error('Ընտրիր դիտարկման ծառայությունը։');
  const total = Number(input.total), matches = Number(input.matches);
  if (!Number.isInteger(total) || total < 1 || total > 100 || !Number.isInteger(matches) || matches < 0 || matches > total) throw new Error('Նշիր 1–100 դիտարկված արդյունք և դրանցից համապատասխանող քանակը։');
  return {id: `${now.getTime()}-${Math.random().toString(36).slice(2, 9)}`, at: now.toISOString(),
    service: input.service, total, matches, notes: clean(input.notes, 1000)};
}
export function importedData(input, existing, now = new Date()) {
  if (!input || input.version !== VERSION || !input.config || typeof input.config !== 'object') throw new Error('Այս ֆայլը Reframe-ի աջակցվող պահուստային պատճեն չէ։');
  const config = normalizeConfig({...input.config, autoEnabled: false, enabledAt: null,
    revision: existing.config.revision + 1, startedOn: existing.config.startedOn || dayKey(now)});
  const observations = Array.isArray(input.observations) ? input.observations.slice(-60).map(o => {
    if (!o || typeof o.at !== 'string' || !Number.isFinite(Date.parse(o.at))) throw new Error('Դիտարկման ամսաթիվը սխալ է։');
    return normalizeObservation(o, new Date(o.at));
  }) : [];
  return {...existing, version: VERSION, config, observations};
}
