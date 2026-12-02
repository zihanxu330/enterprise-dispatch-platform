const test = require('node:test');
const assert = require('node:assert/strict');
const { replay } = require('./replay');

function station(id, lat, lng, workers) {
  return { id, name: id, status: 'active', lat, lng, workers };
}

function worker(id, rating) {
  return { id, name: id, status: 'available', skill: '日常保洁', rating, activeOrders: 0 };
}

test('旧规则把同一时段叠给最近的人，加权规则会把第二单让给负荷更低的人', () => {
  const stations = [
    station('NEAR', 31.23, 121.47, [worker('near', 4.6)]),
    station('FAR', 31.248, 121.47, [worker('far', 4.6)]),
  ];
  const orders = [
    { id: 'A', type: 'daily', lat: 31.23, lng: 121.47, date: '周一', time: '09:00', noteTags: [] },
    { id: 'B', type: 'daily', lat: 31.23, lng: 121.47, date: '周一', time: '09:00', noteTags: [] },
  ];
  const result = replay(orders, stations);
  assert.equal(result.baseline.conflicts, 1);
  assert.equal(result.picks.baseline[0].workerId, 'near');
  assert.equal(result.picks.baseline[1].workerId, 'near');
  assert.equal(result.weighted.conflicts, 0);
  assert.equal(result.picks.weighted[0].workerId, 'near');
  assert.equal(result.picks.weighted[1].workerId, 'far');
  assert.equal(result.weighted.assigned, 2);
});
