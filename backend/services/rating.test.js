const test = require('node:test');
const assert = require('node:assert/strict');
const { averageRating, blendedRating } = require('./rating');

test('评价平均分忽略空值和越界值', () => {
  assert.equal(averageRating([5, 4, null, 0, 9]), 4.5);
  assert.equal(averageRating([]), null);
});

test('原评分占一份，一条五星不会直接改成五分', () => {
  assert.equal(blendedRating(4.8, [5]), 4.9);
  assert.equal(blendedRating(4.8, []), 4.8);
});
