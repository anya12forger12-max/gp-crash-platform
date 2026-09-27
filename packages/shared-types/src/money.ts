import Decimal from "decimal.js";

/** Money values always travel/round as 8-decimal strings. Never use JS floats for money. */
export type Money = string;

export function toMoney(value: Decimal.Value): Money {
  return new Decimal(value).toDecimalPlaces(8).toString();
}

export function toDecimal(value: Money | Decimal.Value): Decimal {
  return new Decimal(value ?? 0);
}

export function moneyAdd(a: Money, b: Money): Money {
  return toMoney(toDecimal(a).plus(toDecimal(b)));
}

export function moneySub(a: Money, b: Money): Money {
  return toMoney(toDecimal(a).minus(toDecimal(b)));
}

export function moneyMul(a: Money, b: Decimal.Value): Money {
  return toMoney(toDecimal(a).times(new Decimal(b)));
}

/** Same formula as the DB CHECK constraint: balance must never go negative. */
export function isNonNegative(value: Money): boolean {
  return toDecimal(value).gte(0);
}