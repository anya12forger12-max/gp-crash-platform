'use strict';

// Money is represented as an integer number of 1e-8 units so that repeated
// stakes, payouts and profit calculations never drift like binary floats.
// JS numbers are only used at DOM/display boundaries (see toNumber).
const DECIMALS = 8;
const SCALE = 10n ** BigInt(DECIMALS);

function parse(value) {
    if (typeof value === 'bigint') return value;
    if (typeof value === 'number') {
        if (!Number.isFinite(value)) throw new TypeError(`Invalid money value: ${value}`);
        return parseDecimal(String(value));
    }
    if (typeof value !== 'string') throw new TypeError(`Invalid money value: ${value}`);
    return parseDecimal(value);
}

function parseDecimal(text) {
    // Accept currency symbols, thousands separators and surrounding space,
    // e.g. "₹3.75", "-1,234.50000000", " 2.5 ".
    const cleaned = text.trim().replace(/[^0-9+\-.eE]/g, '');
    if (!cleaned || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(cleaned)) {
        throw new TypeError(`Invalid money value: ${text}`);
    }

    const negative = cleaned.startsWith('-');
    const [mantissa, exponentText] = cleaned.split(/[eE]/);
    const unsigned = mantissa.replace(/^[+-]/, '');
    const [whole, fraction = ''] = unsigned.split('.');
    const digits = (whole + fraction).replace(/^0+(?=\d)/, '') || '0';
    const exponent = exponentText === undefined ? 0 : Number(exponentText);

    if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > DECIMALS * 12) {
        throw new TypeError(`Money exponent is out of range: ${text}`);
    }

    // scaleExponent is the power of ten needed to express the value in 1e-8
    // units. Handling it with BigInt avoids both float drift and the infinite
    // recursion that used to happen for values >= 1e21, where toFixed()
    // returns exponential notation.
    const scaleExponent = exponent - fraction.length + DECIMALS;
    let units;
    if (scaleExponent >= 0) {
        units = BigInt(digits) * (10n ** BigInt(scaleExponent));
    } else {
        const divisor = 10n ** BigInt(-scaleExponent);
        units = (BigInt(digits) + divisor / 2n) / divisor;
    }
    return negative ? -units : units;
}

function fromNumber(value) {
    if (!Number.isFinite(value)) throw new TypeError(`Invalid money value: ${value}`);
    return parseDecimal(value.toFixed(DECIMALS));
}

function format(units) {
    const value = parse(units);
    const negative = value < 0n;
    const absolute = negative ? -value : value;
    const whole = absolute / SCALE;
    const fraction = String(absolute % SCALE).padStart(DECIMALS, '0');
    return `${negative ? '-' : ''}${whole}.${fraction}`;
}

function add(a, b) {
    return parse(a) + parse(b);
}

function subtract(a, b) {
    return parse(a) - parse(b);
}

function multiply(a, b) {
    const left = parse(a);
    const right = parse(b);
    const sign = (left < 0n) === (right < 0n) ? 1n : -1n;
    const product = (left < 0n ? -left : left) * (right < 0n ? -right : right);
    return sign * ((product + SCALE / 2n) / SCALE);
}

function divide(a, b) {
    const numerator = parse(a);
    const denominator = parse(b);
    if (denominator === 0n) throw new RangeError('Cannot divide by zero money value');
    const sign = (numerator < 0n) === (denominator < 0n) ? 1n : -1n;
    const top = (numerator < 0n ? -numerator : numerator) * SCALE;
    const bottom = denominator < 0n ? -denominator : denominator;
    return sign * ((top + bottom / 2n) / bottom);
}

function compare(a, b) {
    const left = parse(a);
    const right = parse(b);
    return left < right ? -1 : left > right ? 1 : 0;
}

const gt = (a, b) => compare(a, b) > 0;
const gte = (a, b) => compare(a, b) >= 0;
const lt = (a, b) => compare(a, b) < 0;
const lte = (a, b) => compare(a, b) <= 0;

function toNumber(units) {
    return Number(parse(units)) / Number(SCALE);
}

function min(a, b) {
    const left = parse(a);
    const right = parse(b);
    return left <= right ? left : right;
}

function max(a, b) {
    const left = parse(a);
    const right = parse(b);
    return left >= right ? left : right;
}

module.exports = {
    DECIMALS,
    SCALE,
    parse,
    fromNumber,
    format,
    add,
    subtract,
    multiply,
    divide,
    compare,
    gt,
    gte,
    lt,
    lte,
    toNumber,
    min,
    max
};
