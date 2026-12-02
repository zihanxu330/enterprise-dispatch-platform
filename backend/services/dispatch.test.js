const test = require('node:test');
const assert = require('node:assert/strict');
const { decideDispatch, extractNoteTags, checkWorker } = require('./dispatch');

function station(id, lat, lng, workers, status = 'active') {
  return { id, name: id, status, lat, lng, workers };
}

function worker(id, skill, rating, extra = {}) {
  return {
    id,
    name: id,
    status: 'available',
    skill,
    rating,
    activeOrders: 0,
    ...extra,
  };
}

const origin = { lat: 31.23, lng: 121.47 };

test('最近且技能相符的空闲工人胜出', () => {
  const decision = decideDispatch(
    { type: 'daily', lat: origin.lat, lng: origin.lng, noteTags: [] },
    [
      station('NEAR', 31.23, 121.47, [worker('near', '日常保洁', 4.8)]),
      station('FAR', 31.302, 121.47, [worker('far', '日常保洁', 5)]),
    ],
  );
  assert.equal(decision.outcome, 'assigned');
  assert.equal(decision.workerId, 'near');
  assert.ok(decision.candidates.some((item) => item.workerId === 'far'));
  assert.match(decision.reason, /距/);
});

test('稍远但评分明显更高时可以胜过最近的人', () => {
  const decision = decideDispatch(
    { type: 'daily', lat: origin.lat, lng: origin.lng, noteTags: [] },
    [
      station('NEAR', 31.248, 121.47, [worker('close-low', '日常保洁', 3)]),
      station('MID', 31.302, 121.47, [worker('far-high', '日常保洁', 5)]),
    ],
  );
  assert.equal(decision.workerId, 'far-high');
});

test('该时段已排满的工人被淘汰', () => {
  const decision = decideDispatch(
    { type: 'daily', lat: origin.lat, lng: origin.lng, noteTags: [] },
    [
      station('NEAR', 31.23, 121.47, [
        worker('full', '日常保洁', 5, { activeOrders: 3 }),
        worker('free-one', '日常保洁', 4.2),
      ]),
    ],
  );
  assert.equal(decision.workerId, 'free-one');
  assert.equal(decision.candidates.some((item) => item.workerId === 'full'), false);
});

test('同一地点，当前时段负荷更低的人胜出', () => {
  const decision = decideDispatch(
    { type: 'daily', lat: origin.lat, lng: origin.lng, date: '今日', time: '09:00', noteTags: [] },
    [station('S', 31.23, 121.47, [
      worker('loaded', '日常保洁', 4.8, { activeOrders: 2 }),
      worker('free', '日常保洁', 4.8, { activeOrders: 0 }),
    ])],
  );
  assert.equal(decision.workerId, 'free');
  const loaded = decision.candidates.find((item) => item.workerId === 'loaded');
  assert.ok(loaded.score < decision.score);
});

test('日常保洁的三小时会挡住紧接着的开始时间，挡不住下午', () => {
  const morning = [{ date: '明天', time: '09:00', type: 'daily' }];
  const blocked = decideDispatch(
    { type: 'daily', lat: origin.lat, lng: origin.lng, date: '明天', time: '10:00', noteTags: [] },
    [station('S', 31.23, 121.47, [
      worker('held', '日常保洁', 5, { bookings: morning }),
      worker('open', '日常保洁', 4),
    ])],
  );
  assert.equal(blocked.workerId, 'open');
  const later = decideDispatch(
    { type: 'daily', lat: origin.lat, lng: origin.lng, date: '明天', time: '14:00', noteTags: [] },
    [station('S', 31.23, 121.47, [worker('held', '日常保洁', 5, { bookings: morning })])],
  );
  assert.equal(later.workerId, 'held');
});

test('上一单结束后还要留出两单之间的路程时间', () => {
  const earlier = {
    date: '明天',
    time: '09:00',
    type: 'daily',
    lat: 31.23,
    lng: 121.47,
  };
  const held = worker('held', '日常保洁', 5, { bookings: [earlier] });
  const soon = decideDispatch(
    { type: 'daily', lat: 31.48, lng: 121.47, date: '明天', time: '12:30', noteTags: [] },
    [station('S', 31.23, 121.47, [held, worker('open', '日常保洁', 4)])],
  );
  assert.equal(soon.workerId, 'open');
  const later = decideDispatch(
    { type: 'daily', lat: 31.48, lng: 121.47, date: '明天', time: '13:00', noteTags: [] },
    [station('S', 31.23, 121.47, [held])],
  );
  assert.equal(later.workerId, 'held');
});

test('跨过午夜的服务会占到第二天早上', () => {
  const overnight = [{ date: '2026-12-02', time: '22:00', type: 'nanny' }];
  const night = worker('night', '日常保洁', 5, { bookings: overnight });
  const early = decideDispatch(
    { type: 'daily', lat: origin.lat, lng: origin.lng, date: '2026-12-03', time: '05:00', noteTags: [] },
    [station('S', 31.23, 121.47, [night, worker('open', '日常保洁', 4)])],
  );
  assert.equal(early.workerId, 'open');
  const morning = decideDispatch(
    { type: 'daily', lat: origin.lat, lng: origin.lng, date: '2026-12-03', time: '10:00', noteTags: [] },
    [station('S', 31.23, 121.47, [night])],
  );
  assert.equal(morning.workerId, 'night');
});

test('深度清洁的六小时算进下午两点的负荷，四点之后不再重叠', () => {
  const deepMorning = [
    { date: '明天', time: '09:00', type: 'deep' },
    { date: '明天', time: '09:00', type: 'deep' },
    { date: '明天', time: '09:00', type: 'deep' },
  ];
  const blocked = decideDispatch(
    { type: 'daily', lat: origin.lat, lng: origin.lng, date: '明天', time: '14:00', noteTags: [] },
    [station('S', 31.23, 121.47, [worker('deep', '日常保洁', 5, { bookings: deepMorning })])],
  );
  assert.equal(blocked.outcome, 'manual');
  const later = decideDispatch(
    { type: 'daily', lat: origin.lat, lng: origin.lng, date: '明天', time: '16:00', noteTags: [] },
    [station('S', 31.23, 121.47, [worker('deep', '日常保洁', 5, { bookings: deepMorning })])],
  );
  assert.equal(later.workerId, 'deep');
  assert.equal(later.candidates[0].activeOrders, 0);
});

test('只统计同一日期同一时段的在途单', () => {
  const decision = decideDispatch(
    { type: 'daily', lat: origin.lat, lng: origin.lng, date: '明天', time: '14:00', noteTags: [] },
    [station('S', 31.23, 121.47, [
      worker('morning', '日常保洁', 4.5, { slotLoads: { '今天|09:00': 3 } }),
      worker('afternoon', '日常保洁', 4.5, { slotLoads: { '明天|14:00': 3 } }),
    ])],
  );
  assert.equal(decision.workerId, 'morning');
});

test('深度清洁不接受只有日常保洁技能的人', () => {
  const decision = decideDispatch(
    { type: 'deep', lat: origin.lat, lng: origin.lng, noteTags: [] },
    [
      station('NEAR', 31.23, 121.47, [
        worker('daily', '日常保洁', 5),
        worker('deep', '深度清洁', 4.4),
      ]),
    ],
  );
  assert.equal(decision.workerId, 'deep');
});

test('没有合法候选人时留给人工', () => {
  const decision = decideDispatch(
    { type: 'nanny', lat: origin.lat, lng: origin.lng, noteTags: [] },
    [station('NEAR', 31.23, 121.47, [worker('daily', '日常保洁', 5)])],
  );
  assert.equal(decision.outcome, 'manual');
  assert.equal(decision.candidates.length, 0);
  assert.match(decision.reason, /没有符合条件/);
});

test('停用站点和超距离工人不进入候选', () => {
  const decision = decideDispatch(
    { type: 'daily', lat: origin.lat, lng: origin.lng, noteTags: [] },
    [
      station('STOP', 31.23, 121.47, [worker('stopped', '日常保洁', 5)], 'stop'),
      station('TOO_FAR', 33.23, 121.47, [worker('remote', '日常保洁', 5)]),
      station('OK', 31.24, 121.47, [worker('city', '日常保洁', 4)]),
    ],
  );
  assert.equal(decision.workerId, 'city');
});

test('备注里的深度要求会改写订单类型', () => {
  const tags = extractNoteTags('请做开荒深度清洁');
  assert.deepEqual(tags, ['deep']);
  const decision = decideDispatch(
    { type: 'daily', lat: origin.lat, lng: origin.lng, noteTags: tags },
    [station('NEAR', 31.23, 121.47, [worker('daily', '日常保洁', 5), worker('deep', '深度清洁', 4)])],
  );
  assert.equal(decision.workerId, 'deep');
});

test('备注要求养老时，日常技能不够', () => {
  const decision = decideDispatch(
    { type: 'daily', lat: origin.lat, lng: origin.lng, noteTags: extractNoteTags('家中有老人需要陪护') },
    [station('NEAR', 31.23, 121.47, [worker('daily', '日常保洁', 5)])],
  );
  assert.equal(decision.outcome, 'manual');
});

test('没有坐标时自动派单留给站长，建议模式仍按评分排序', () => {
  const order = { type: 'daily', noteTags: [] };
  const stations = [station('S', null, null, [
    worker('low', '日常保洁', 3.5),
    worker('high', '日常保洁', 4.9),
  ])];
  assert.equal(decideDispatch(order, stations, { mode: 'auto' }).outcome, 'manual');
  const advice = decideDispatch(order, stations, { mode: 'advise' });
  assert.equal(advice.workerId, 'high');
});

test('同分时工号字典序小的人优先', () => {
  const decision = decideDispatch(
    { type: 'daily', lat: origin.lat, lng: origin.lng, noteTags: [] },
    [station('S', 31.23, 121.47, [worker('W2', '日常保洁', 4.5), worker('W1', '日常保洁', 4.5)])],
  );
  assert.equal(decision.workerId, 'W1');
});

test('空技能只覆盖日常保洁', () => {
  const gate = checkWorker(
    { type: 'deep', lat: origin.lat, lng: origin.lng },
    station('S', 31.23, 121.47, []),
    worker('blank', null, 5),
  );
  assert.equal(gate.ok, false);
  const daily = checkWorker(
    { type: 'daily', lat: origin.lat, lng: origin.lng },
    station('S', 31.23, 121.47, []),
    worker('blank', null, 5),
  );
  assert.equal(daily.ok, true);
});
