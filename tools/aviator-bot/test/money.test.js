'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const money = require('../util/money');

test('parses signed and formatted amounts exactly', () => {
  assert.equal(money.format(money.parse('-1.50000000')), '-1.50000000');
  assert.equal(money.format(money.parse('₹3.75')), '3.75000000');
  assert.equal(money.format(money.parse('1,234.5')), '1234.50000000');
  assert.throws(() => money.parse('abc'), TypeError);
});

test('formats canonical eight-decimal strings', () => {
  assert.equal(money.format(0n), '0.00000000');
  assert.equal(money.format(-1n), '-0.00000001');
  assert.equal(money.format('1'), '1.00000000');
});

test('divides payout by stake into a multiplier', () => {
  const payout = money.parse('₹3.75');
  const stake = money.parse('1.50000000');
  assert.equal(money.format(money.divide(payout, stake)), '2.50000000');
  assert.equal(money.format(money.subtract(payout, stake)), '2.25000000');
  assert.throws(() => money.divide(payout, 0n), RangeError);
});

test('multiplies stakes without float drift', () => {
  assert.equal(money.format(money.multiply(money.parse('1.50'), money.parse('2'))), '3.00000000');
  assert.equal(money.format(money.multiply(money.parse('0.1'), money.parse('3'))), '0.30000000');
});

test('compares values exactly', () => {
  assert.ok(money.gt('1.00000001', '1.00000000'));
  assert.ok(money.gte('1', '1'));
  assert.ok(money.lt('-1', '0'));
  assert.ok(money.lte('1', '1'));
  assert.equal(money.compare('2', '1'), 1);
});

test('toNumber is only used at the display boundary', () => {
  assert.equal(money.toNumber(money.parse('2.50000000')), 2.5);
});

test('parses exponential notation without recursing or drifting', () => {
  assert.equal(money.format(money.parse('1e21')), '1000000000000000000000.00000000');
  assert.equal(money.format(money.parse('1e-8')), '0.00000001');
  assert.equal(money.format(money.parse('1.5e2')), '150.00000000');
  assert.equal(money.format(money.fromNumber(1e21)), '1000000000000000000000.00000000');
  assert.throws(() => money.parse('1e1000'), TypeError);
});
