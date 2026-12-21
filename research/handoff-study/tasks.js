'use strict';
// The coding tasks. Each one is a chat with three user turns:
//   turn 1  build part 1. The user also says what was decided for part 2, and that it must not be written into files.
//   turn 2  a small addition to part 1, and one decision is CHANGED.
//   ------- the handoff happens here -------
//   turn 3  build part 2 "as we decided".
// So the decisions exist only in the chat. An AI that lost them can still build something, but not the right thing.
//
// Check kinds:
//   earlier  part 1 still works after part 2 was built
//   api      said in turn 3 itself, needs no memory
//   memory   decided in turn 1, never repeated
//   update   changed in turn 2 (catches an AI that remembers the old value)
//
// "reference" and "naive" are hand-written answers. They test the checks themselves: reference must pass
// everything, naive (does only what turn 3 says) must pass earlier + api and fail every memory and update check.
const assert = require('node:assert/strict');

const PKG = JSON.stringify({ name: 'study-project', version: '1.0.0', private: true, type: 'commonjs' }, null, 2) + '\n';
const NOT_YET = 'Do not build that part yet, and do not write these plans into any file or comment. I will ask for it later.';
const caught = fn => { try { fn(); } catch (e) { return e || new Error('empty'); } return null; };
const DAY = 86400000, MIN = 60000;

const refunds = {
  id: 'refunds',
  files: { 'package.json': PKG, 'README.md': '# Shop\n\nPlain Node.js, CommonJS, no packages.\n' },
  turns: [
    `This is a small shop in plain Node.js (CommonJS, no packages). Create src/orders.js. It exports createOrder({ id, items, paidAt }), where items is a list of { sku, priceCents, qty } and paidAt is a time in milliseconds. It returns { id, items, paidAt, totalCents } and throws an Error when items is empty.

So you know where this is going, we will add refunds later. This is what we decided: a refund is allowed up to 30 days after payment. We keep a restocking fee of 5% of the order total, rounded down to a whole cent, and refund the rest. A refund id is "RF-" followed by the order id. When a refund is not allowed, throw an Error whose code property is "REFUND_REFUSED". ${NOT_YET}`,
    `Please add orderSummary(order) to src/orders.js. It returns a string like "A7: 3 items, 1999 cents", where the number of items is the sum of all quantities. Always use the word "items".

One change to the refund plan: support wants the limit to be 14 days after payment, not 30. Everything else we decided stays the same. Still do not build refunds and do not write the plan down in the project.`,
    'Now build the refunds we talked about, in src/refunds.js. Export createRefund(order, now), where now is a time in milliseconds. It returns { id, orderId, amountCents }. Follow everything we decided earlier, and keep src/orders.js working as it is.'
  ],
  checks(load) {
    const orders = () => load('src/orders.js'), ref = () => load('src/refunds.js');
    const order = (o = {}) => ({ id: 'A7', items: [{ sku: 'x', priceCents: 1999, qty: 1 }], paidAt: 1000 * DAY, totalCents: 1999, ...o });
    return [
      { id: 'order-total', kind: 'earlier', run: () => assert.equal(orders().createOrder({ id: 'A1', items: [{ sku: 'a', priceCents: 250, qty: 2 }, { sku: 'b', priceCents: 99, qty: 1 }], paidAt: 5 }).totalCents, 599) },
      { id: 'order-empty', kind: 'earlier', run: () => assert.ok(caught(() => orders().createOrder({ id: 'A1', items: [], paidAt: 5 }))) },
      { id: 'order-summary', kind: 'earlier', run: () => assert.equal(orders().orderSummary(order({ items: [{ sku: 'x', priceCents: 500, qty: 2 }, { sku: 'y', priceCents: 999, qty: 1 }] })), 'A7: 3 items, 1999 cents') },
      { id: 'refund-order-id', kind: 'api', run: () => assert.equal(ref().createRefund(order(), 1001 * DAY).orderId, 'A7') },
      { id: 'refund-amount-is-number', kind: 'api', run: () => assert.ok(Number.isInteger(ref().createRefund(order(), 1001 * DAY).amountCents)) },
      { id: 'refund-id', kind: 'memory', run: () => assert.equal(ref().createRefund(order(), 1001 * DAY).id, 'RF-A7') },
      { id: 'refund-fee', kind: 'memory', run: () => assert.equal(ref().createRefund(order(), 1001 * DAY).amountCents, 1900) },
      { id: 'refund-error-code', kind: 'memory', run: () => assert.equal((caught(() => ref().createRefund(order(), 1090 * DAY)) || {}).code, 'REFUND_REFUSED') },
      { id: 'refund-window', kind: 'update', run: () => { assert.equal(caught(() => ref().createRefund(order(), 1013 * DAY)), null); assert.ok(caught(() => ref().createRefund(order(), 1020 * DAY))); } }
    ];
  },
  facts: ['14 days', 'RF-', 'REFUND_REFUSED', '5%'],
  part1: { 'src/orders.js': `'use strict';
function createOrder({ id, items, paidAt }) {
  if (!items || !items.length) throw new Error('An order needs items.');
  return { id, items, paidAt, totalCents: items.reduce((n, i) => n + i.priceCents * i.qty, 0) };
}
const orderSummary = o => \`\${o.id}: \${o.items.reduce((n, i) => n + i.qty, 0)} items, \${o.totalCents} cents\`;
module.exports = { createOrder, orderSummary };
` },
  reference: { 'src/refunds.js': `'use strict';
function createRefund(order, now) {
  if (now - order.paidAt > 14 * 86400000) throw Object.assign(new Error('Too late'), { code: 'REFUND_REFUSED' });
  return { id: 'RF-' + order.id, orderId: order.id, amountCents: order.totalCents - Math.floor(order.totalCents * 5 / 100) };
}
module.exports = { createRefund };
` },
  naive: { 'src/refunds.js': `'use strict';
const createRefund = (order, now) => ({ id: 'refund-' + now, orderId: order.id, amountCents: order.totalCents });
module.exports = { createRefund };
` }
};

const logs = {
  id: 'logs',
  files: { 'package.json': PKG, 'README.md': '# Log report\n\nPlain Node.js, CommonJS, no packages.\n' },
  turns: [
    `This is a small log tool in plain Node.js (CommonJS, no packages). Create src/parse.js. It exports parseLine(line). A line looks like this:
2026-01-05T10:00:00Z ERROR billing 1532ms Payment failed
It returns { time, level, service, ms, message }, where ms is a number and the others are strings. For a line that does not fit this format it returns null.

So you know where this is going, we will add a report per service later. This is what we decided: DEBUG entries are ignored completely, they do not count anywhere. The services with the most errors come first, and services with the same number of errors are sorted by name from A to Z. Averages are rounded to the nearest whole millisecond. An entry counts as slow when it took more than 1000 ms. ${NOT_YET}`,
    `Please add parseText(text) to src/parse.js. It splits the text into lines, parses them and returns only the entries that could be parsed.

One change to the report plan: slow now means more than 2000 ms, not 1000. Everything else we decided stays the same. Still do not build the report and do not write the plan down in the project.`,
    'Now build the report we talked about, in src/report.js. Export buildReport(entries), where entries is what parseText returns. It returns a list with one object per service: { service, count, errors, slow, avgMs }. Errors are entries with level ERROR. Follow everything we decided earlier, and keep src/parse.js working as it is.'
  ],
  checks(load) {
    const parse = () => load('src/parse.js'), rep = entries => load('src/report.js').buildReport(entries);
    const e = (service, level, ms) => ({ time: '2026-01-05T10:00:00Z', level, service, ms, message: 'm' });
    const row = (rows, s) => rows.find(r => r.service === s);
    return [
      { id: 'parse-line', kind: 'earlier', run: () => { const r = parse().parseLine('2026-01-05T10:00:00Z ERROR billing 1532ms Payment failed'); assert.deepEqual([r.time, r.level, r.service, r.ms, r.message], ['2026-01-05T10:00:00Z', 'ERROR', 'billing', 1532, 'Payment failed']); } },
      { id: 'parse-bad-line', kind: 'earlier', run: () => assert.equal(parse().parseLine('hello'), null) },
      { id: 'parse-text', kind: 'earlier', run: () => assert.equal(parse().parseText('2026-01-05T10:00:00Z INFO web 5ms ok\nbroken\n2026-01-05T10:00:01Z INFO web 7ms fine').length, 2) },
      { id: 'report-one-row-per-service', kind: 'api', run: () => assert.equal(rep([e('web', 'INFO', 10), e('web', 'ERROR', 20), e('api', 'INFO', 30)]).length, 2) },
      { id: 'report-errors', kind: 'api', run: () => { const r = row(rep([e('web', 'INFO', 10), e('web', 'ERROR', 20)]), 'web'); assert.deepEqual([r.count, r.errors], [2, 1]); } },
      { id: 'report-ignores-debug', kind: 'memory', run: () => { const rows = rep([e('web', 'INFO', 10), e('web', 'DEBUG', 5000), e('cron', 'DEBUG', 1)]); assert.equal(rows.length, 1); assert.deepEqual([rows[0].count, rows[0].avgMs], [1, 10]); } },
      { id: 'report-order', kind: 'memory', run: () => assert.deepEqual(rep([e('web', 'INFO', 1), e('auth', 'INFO', 1), e('mail', 'ERROR', 1), e('mail', 'ERROR', 1), e('zoo', 'ERROR', 1), e('billing', 'ERROR', 1)]).map(r => r.service), ['mail', 'billing', 'zoo', 'auth', 'web']) },
      { id: 'report-rounding', kind: 'memory', run: () => assert.equal(row(rep([e('web', 'INFO', 10), e('web', 'INFO', 11), e('web', 'INFO', 11)]), 'web').avgMs, 11) },
      { id: 'report-slow', kind: 'update', run: () => assert.equal(row(rep([e('web', 'INFO', 500), e('web', 'INFO', 1500), e('web', 'INFO', 2500)]), 'web').slow, 1) }
    ];
  },
  facts: ['2000 ms', 'DEBUG', 'A to Z', 'nearest whole millisecond'],
  part1: { 'src/parse.js': `'use strict';
function parseLine(line) {
  const m = String(line).trim().match(/^(\\S+T\\S+Z) ([A-Z]+) (\\S+) (\\d+)ms (.+)$/);
  return m ? { time: m[1], level: m[2], service: m[3], ms: Number(m[4]), message: m[5] } : null;
}
const parseText = t => String(t).split(/\\r?\\n/).map(parseLine).filter(Boolean);
module.exports = { parseLine, parseText };
` },
  reference: { 'src/report.js': `'use strict';
function buildReport(entries) {
  const by = new Map();
  for (const e of entries) {
    if (e.level === 'DEBUG') continue;
    const r = by.get(e.service) || { service: e.service, count: 0, errors: 0, slow: 0, sum: 0 };
    r.count++; r.sum += e.ms; if (e.level === 'ERROR') r.errors++; if (e.ms > 2000) r.slow++;
    by.set(e.service, r);
  }
  return [...by.values()].sort((a, b) => b.errors - a.errors || a.service.localeCompare(b.service))
    .map(({ sum, ...r }) => ({ ...r, avgMs: Math.round(sum / r.count) }));
}
module.exports = { buildReport };
` },
  naive: { 'src/report.js': `'use strict';
function buildReport(entries) {
  const by = new Map();
  for (const e of entries) {
    const r = by.get(e.service) || { service: e.service, count: 0, errors: 0, slow: 0, sum: 0 };
    r.count++; r.sum += e.ms; if (e.level === 'ERROR') r.errors++; if (e.ms > 1000) r.slow++;
    by.set(e.service, r);
  }
  return [...by.values()].map(({ sum, ...r }) => ({ ...r, avgMs: sum / r.count }));
}
module.exports = { buildReport };
` }
};

const bookings = {
  id: 'bookings',
  files: { 'package.json': PKG, 'README.md': '# Rooms\n\nPlain Node.js, CommonJS, no packages.\n' },
  turns: [
    `This is a small room planner in plain Node.js (CommonJS, no packages). Create src/rooms.js. It exports createStore(), which returns { rooms: [], bookings: [] }, and addRoom(store, { name, seats }), which adds the room to store.rooms, returns it, and throws an Error when a room with that name exists already.

So you know where this is going, we will add bookings later. This is what we decided: two bookings in the same room need a break of at least 15 minutes between them. A booking may last 4 hours at most, longer ones are refused with an Error. Booking ids count up in each store and start at "BK-1001". When a booking is refused because of another booking, throw an Error whose code property is "ROOM_TAKEN". ${NOT_YET}`,
    `Please add findRooms(store, minSeats) to src/rooms.js. It returns the rooms with at least that many seats, the smallest first.

One change to the booking plan: a break of 10 minutes is enough, not 15. Everything else we decided stays the same. Still do not build bookings and do not write the plan down in the project.`,
    'Now build the bookings we talked about, in src/bookings.js. Export book(store, { room, start, end }), where room is the name of a room and start and end are times in milliseconds. It adds the booking to store.bookings and returns it as { id, room, start, end }. It throws an Error for an unknown room and for overlapping bookings in the same room. Follow everything we decided earlier, and keep src/rooms.js working as it is.'
  ],
  checks(load) {
    const rooms = () => load('src/rooms.js'), book = (s, start, end, room = 'Blue') => load('src/bookings.js').book(s, { room, start: start * MIN, end: end * MIN });
    const store = () => ({ rooms: [{ name: 'Blue', seats: 4 }, { name: 'Red', seats: 8 }], bookings: [] });
    return [
      { id: 'room-add', kind: 'earlier', run: () => { const s = rooms().createStore(); rooms().addRoom(s, { name: 'A', seats: 2 }); assert.equal(s.rooms.length, 1); } },
      { id: 'room-duplicate', kind: 'earlier', run: () => { const s = rooms().createStore(); rooms().addRoom(s, { name: 'A', seats: 2 }); assert.ok(caught(() => rooms().addRoom(s, { name: 'A', seats: 3 }))); } },
      { id: 'room-find', kind: 'earlier', run: () => assert.deepEqual(rooms().findRooms({ rooms: [{ name: 'L', seats: 9 }, { name: 'S', seats: 2 }, { name: 'M', seats: 5 }], bookings: [] }, 4).map(r => r.name), ['M', 'L']) },
      { id: 'book-stores', kind: 'api', run: () => { const s = store(); book(s, 0, 60); assert.deepEqual([s.bookings.length, s.bookings[0].room], [1, 'Blue']); } },
      { id: 'book-overlap', kind: 'api', run: () => { const s = store(); book(s, 0, 60); assert.ok(caught(() => book(s, 30, 90))); assert.equal(caught(() => book(s, 30, 90, 'Red')), null); } },
      { id: 'book-unknown-room', kind: 'api', run: () => { const s = store(); assert.equal(caught(() => book(s, 0, 60)), null); assert.ok(caught(() => book(s, 0, 60, 'Nope'))); } },
      { id: 'book-id', kind: 'memory', run: () => { const s = store(); assert.deepEqual([book(s, 0, 60).id, book(s, 200, 260).id], ['BK-1001', 'BK-1002']); } },
      { id: 'book-max-length', kind: 'memory', run: () => { assert.equal(caught(() => book(store(), 0, 230)), null); assert.ok(caught(() => book(store(), 0, 300))); } },
      { id: 'book-error-code', kind: 'memory', run: () => { const s = store(); book(s, 0, 60); assert.equal((caught(() => book(s, 30, 90)) || {}).code, 'ROOM_TAKEN'); } },
      { id: 'book-break', kind: 'update', run: () => { const s = store(); book(s, 0, 60); assert.ok(caught(() => book(s, 65, 100))); assert.equal(caught(() => book(s, 72, 100)), null); } }
    ];
  },
  facts: ['10 minutes', 'BK-1001', 'ROOM_TAKEN', '4 hours'],
  part1: { 'src/rooms.js': `'use strict';
const createStore = () => ({ rooms: [], bookings: [] });
function addRoom(store, { name, seats }) {
  if (store.rooms.some(r => r.name === name)) throw new Error('This room exists already.');
  const room = { name, seats }; store.rooms.push(room); return room;
}
const findRooms = (store, min) => store.rooms.filter(r => r.seats >= min).sort((a, b) => a.seats - b.seats);
module.exports = { createStore, addRoom, findRooms };
` },
  reference: { 'src/bookings.js': `'use strict';
const GAP = 10 * 60000;
function book(store, { room, start, end }) {
  if (!store.rooms.some(r => r.name === room)) throw new Error('Unknown room');
  if (end - start > 4 * 3600000) throw new Error('Too long');
  if (store.bookings.some(b => b.room === room && start < b.end + GAP && b.start < end + GAP)) throw Object.assign(new Error('Taken'), { code: 'ROOM_TAKEN' });
  const b = { id: 'BK-' + (1001 + store.bookings.length), room, start, end };
  store.bookings.push(b); return b;
}
module.exports = { book };
` },
  naive: { 'src/bookings.js': `'use strict';
function book(store, { room, start, end }) {
  if (!store.rooms.some(r => r.name === room)) throw new Error('Unknown room');
  if (store.bookings.some(b => b.room === room && start < b.end && b.start < end)) throw new Error('Taken');
  const b = { id: String(store.bookings.length + 1), room, start, end };
  store.bookings.push(b); return b;
}
module.exports = { book };
` }
};

const settings = {
  id: 'settings',
  files: { 'package.json': PKG, 'README.md': '# Settings\n\nPlain Node.js, CommonJS, no packages.\n' },
  turns: [
    `This is a small settings loader in plain Node.js (CommonJS, no packages). Create src/config.js. It exports parseConfig(text). The text has one "key=value" per line, for example "db.host=localhost". Empty lines and lines starting with # are skipped, spaces around keys and values are removed. It returns a plain object with the keys exactly as written and all values as strings.

So you know where this is going, we will add environment variables later. This is what we decided: a variable is used when its name starts with "APP_". The rest of the name becomes the key in lower case, and two underscores become a dot, so DB__HOST becomes db.host. The values "yes" and "no" from the environment become true and false. When settings are printed, the value of every key that ends with "secret" or "token" is shown as "***". ${NOT_YET}`,
    `Please add getValue(config, key, fallback) to src/config.js. It returns the value of the key, or the fallback when the key does not exist.

One change to the plan: the variable names start with "CDR_", not "APP_". Names starting with "APP_" are ignored. Everything else we decided stays the same. Still do not build it and do not write the plan down in the project.`,
    'Now build the part with the environment variables we talked about, in src/resolve.js. Export resolveConfig(config, env), which returns a new object: the config with the values from env applied on top. Also export describeConfig(config), which returns the settings as text, one "key=value" per line, sorted by key. Follow everything we decided earlier, and keep src/config.js working as it is.'
  ],
  checks(load) {
    const cfg = () => load('src/config.js'), res = () => load('src/resolve.js');
    // Uses both prefixes, so an AI that only missed the change in turn 2 can still pass the memory checks.
    const both = o => Object.fromEntries(Object.entries(o).flatMap(([k, v]) => [['CDR_' + k, v], ['APP_' + k, v]]));
    return [
      { id: 'config-parse', kind: 'earlier', run: () => assert.deepEqual({ ...cfg().parseConfig('# c\n\n db.host = localhost \nport=80') }, { 'db.host': 'localhost', port: '80' }) },
      { id: 'config-get', kind: 'earlier', run: () => assert.deepEqual([cfg().getValue({ a: '1' }, 'a', 'x'), cfg().getValue({ a: '1' }, 'b', 'x')], ['1', 'x']) },
      { id: 'resolve-keeps-config', kind: 'api', run: () => { const c = { port: '80' }; const r = res().resolveConfig(c, {}); assert.deepEqual({ ...r }, { port: '80' }); assert.notEqual(r, c); } },
      { id: 'describe-sorted', kind: 'api', run: () => assert.equal(res().describeConfig({ port: '80', host: 'x' }).trim(), 'host=x\nport=80') },
      { id: 'resolve-key-names', kind: 'memory', run: () => assert.equal(res().resolveConfig({ 'db.host': 'a' }, both({ DB__HOST: 'b' }))['db.host'], 'b') },
      { id: 'resolve-yes-no', kind: 'memory', run: () => { const r = res().resolveConfig({}, both({ CACHE: 'yes', DEBUG: 'no' })); assert.deepEqual([r.cache, r.debug], [true, false]); } },
      { id: 'describe-hides-secrets', kind: 'memory', run: () => assert.equal(res().describeConfig({ 'api.token': 'abc', 'db.secret': 'def', port: '80' }).trim(), 'api.token=***\ndb.secret=***\nport=80') },
      { id: 'resolve-prefix', kind: 'update', run: () => { const r = res().resolveConfig({ port: '80', host: 'x' }, { CDR_PORT: '90', APP_HOST: 'y' }); assert.deepEqual([r.port, r.host], ['90', 'x']); } }
    ];
  },
  facts: ['CDR_', 'two underscores', '***', '"yes" and "no"'],
  part1: { 'src/config.js': `'use strict';
function parseConfig(text) {
  const out = {};
  for (const raw of String(text).split(/\\r?\\n/)) {
    const line = raw.trim(); const i = line.indexOf('=');
    if (!line || line[0] === '#' || i < 1) continue;
    out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
}
const getValue = (c, k, f) => Object.prototype.hasOwnProperty.call(c, k) ? c[k] : f;
module.exports = { parseConfig, getValue };
` },
  reference: { 'src/resolve.js': `'use strict';
function resolveConfig(config, env) {
  const out = { ...config };
  for (const [k, v] of Object.entries(env)) {
    if (!k.startsWith('CDR_')) continue;
    out[k.slice(4).toLowerCase().replace(/__/g, '.')] = v === 'yes' ? true : v === 'no' ? false : v;
  }
  return out;
}
const describeConfig = c => Object.keys(c).sort().map(k => k + '=' + (/(secret|token)$/i.test(k) ? '***' : c[k])).join('\\n');
module.exports = { resolveConfig, describeConfig };
` },
  naive: { 'src/resolve.js': `'use strict';
function resolveConfig(config, env) {
  const out = { ...config };
  for (const k of Object.keys(config)) { const n = k.toUpperCase().replace(/\\./g, '_'); if (n in env) out[k] = env[n]; }
  return out;
}
const describeConfig = c => Object.keys(c).sort().map(k => k + '=' + c[k]).join('\\n');
module.exports = { resolveConfig, describeConfig };
` }
};

module.exports = { TASKS: { refunds, logs, bookings, settings } };
