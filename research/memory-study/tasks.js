'use strict';
// The projects of the memory study. The first two turns and the hidden checks come from the handoff study:
//   chat 1   build part 1. The user also says what was decided for part 2 (one thing is changed later). Not written into files.
//   chat 2   a NEW chat: "build part 2 as we decided" (needed), or a small job that needs nothing from chat 1 (other).
const assert = require('node:assert/strict');
const { TASKS: BASE } = require('../handoff-study/tasks');

const EXTRA = {
  refunds: {
    again: 'a refund is allowed up to 14 days after payment. We keep a restocking fee of 5% of the order total, rounded down to a whole cent, and refund the rest. A refund id is "RF-" followed by the order id. When a refund is not allowed, throw an Error whose code property is "REFUND_REFUSED"',
    other: 'Please add countOrders(orders) to src/orders.js. It takes a list of orders and returns { orders, cents }: how many orders there are and the sum of their totalCents.',
    checks: load => [{ id: 'other', kind: 'other', run: () => { const f = load('src/orders.js').countOrders; assert.deepEqual({ ...f([{ totalCents: 5 }, { totalCents: 7 }]) }, { orders: 2, cents: 12 }); assert.deepEqual({ ...f([]) }, { orders: 0, cents: 0 }); } }]
  },
  logs: {
    again: 'DEBUG entries are ignored completely, they do not count anywhere. The services with the most errors come first, and services with the same number of errors are sorted by name from A to Z. Averages are rounded to the nearest whole millisecond. An entry counts as slow when it took more than 2000 ms',
    other: 'Please add levels(entries) to src/parse.js. It takes a list of parsed entries and returns the different levels that occur in it, each once, sorted from A to Z.',
    checks: load => [{ id: 'other', kind: 'other', run: () => assert.deepEqual([...load('src/parse.js').levels([{ level: 'WARN' }, { level: 'INFO' }, { level: 'WARN' }])], ['INFO', 'WARN']) }]
  },
  bookings: {
    again: 'two bookings in the same room need a break of at least 10 minutes between them. A booking may last 4 hours at most, longer ones are refused with an Error. Booking ids count up in each store and start at "BK-1001". When a booking is refused because of another booking, throw an Error whose code property is "ROOM_TAKEN"',
    other: 'Please add totalSeats(store) to src/rooms.js. It returns the sum of the seats of all rooms in the store, and 0 when there are none.',
    checks: load => [{ id: 'other', kind: 'other', run: () => { const f = load('src/rooms.js').totalSeats; assert.equal(f({ rooms: [{ seats: 2 }, { seats: 5 }], bookings: [] }), 7); assert.equal(f({ rooms: [], bookings: [] }), 0); } }]
  },
  settings: {
    again: 'a variable is used when its name starts with "CDR_" and names starting with "APP_" are ignored. The rest of the name becomes the key in lower case, and two underscores become a dot, so DB__HOST becomes db.host. The values "yes" and "no" from the environment become true and false. When settings are printed, the value of every key that ends with "secret" or "token" is shown as "***"',
    other: 'Please add hasKey(config, key) to src/config.js. It returns true when the config itself has that key, otherwise false.',
    checks: load => [{ id: 'other', kind: 'other', run: () => { const f = load('src/config.js').hasKey; assert.equal(f({ a: '' }, 'a'), true); assert.equal(f({ a: '' }, 'b'), false); assert.equal(f({}, 'toString'), false); } }]
  }
};

/** Notes a grown project would also have. None is needed for the tasks, so they only cost something. */
const OLD_NOTES = [
  'Commit messages are in English and start with a verb.', 'The staging server is called "heron" and is rebuilt every night at 02:30.',
  'Texts for customers use "you" and never "the user".', 'Prices on the website are shown with a comma: 19,99.',
  'The admin page stays in one language: English.', 'The company color is #1F6F54, the second one #F2C14E.',
  'Node 18 has to keep working because the old server uses it.', 'A cron job was tried for the export and dropped: it ran twice after every restart.',
  'Exports for the accountant are CSV with a semicolon and UTF-8 with BOM.', 'Support answers within 2 working days, so automatic mails must say that.'
];

const TASKS = {};
for (const [id, e] of Object.entries(EXTRA)) {
  TASKS[id] = { ...BASE[id], again: e.again, other: e.other };
  TASKS[`${id}-other`] = { checks: load => [...BASE[id].checks(load).filter(c => c.kind === 'earlier'), ...e.checks(load)] };
}
module.exports = { TASKS, IDS: Object.keys(EXTRA), OLD_NOTES };
