import assert from "node:assert/strict";
import test from "node:test";
import { normalizeOrder, orderGroupLabel, rosterFromOrders } from "../scripts/coupon-cafe24-read.mjs";

const scope = { mallId: "samplas", shopNo: 1 };
const raw = (extra = {}) => ({
  order_id: "20270110-0000001", member_id: "alice", paid: "T", canceled: "F", order_date: "2027-01-10T12:00:00+09:00",
  initial_order_amount: { order_price_amount: "100000.00", coupon_discount_price: "0.00", membership_discount_amount: "0.00" },
  actual_order_amount: { payment_amount: "100000.00" },
  items: [{ order_item_code: "20270110-0000001-01", order_status: "N40", quantity: 1, product_price: "100000.00", option_price: "0.00", coupon_discount_price: "0.00" }],
  ...extra
});

test("order-time group: list name, single-order name, agreement, conflict and absence", () => {
  assert.equal(orderGroupLabel({ group_no_when_ordering: 2 }), "group:2");
  assert.equal(orderGroupLabel({ customer_group_no_when_ordering: "3" }), "group:3");
  assert.equal(orderGroupLabel({ group_no_when_ordering: 3, customer_group_no_when_ordering: "3" }), "group:3");
  assert.equal(orderGroupLabel({ group_no_when_ordering: 2, customer_group_no_when_ordering: "3" }), "UNVERIFIED");
  for (const value of [undefined, null, "", 0, "0", "-1", "abc"]) {
    assert.equal(orderGroupLabel({ customer_group_no_when_ordering: value }), "UNVERIFIED", String(value));
  }
  assert.equal(orderGroupLabel({}), "UNVERIFIED");
});

test("normalizeOrder uses whichever group field the endpoint sent and never invents one", () => {
  assert.equal(normalizeOrder(raw({ customer_group_no_when_ordering: "2" }), [], scope).order.grade, "group:2");
  assert.equal(normalizeOrder(raw({ group_no_when_ordering: 2 }), [], scope).order.grade, "group:2");
  assert.equal(normalizeOrder(raw(), [], scope).order.grade, "UNVERIFIED");
});

test("roster keeps members with unknown group as UNVERIFIED instead of dropping or guessing", () => {
  const roster = rosterFromOrders([
    raw({ order_id: "1", member_id: "alice", group_no_when_ordering: 1, order_date: "2026-10-01T10:00:00+09:00" }),
    raw({ order_id: "2", member_id: "alice", customer_group_no_when_ordering: "2", order_date: "2026-11-01T10:00:00+09:00" }),
    raw({ order_id: "3", member_id: "bob" })
  ]);
  assert.deepEqual(roster.map(entry => [entry.memberId, entry.grade, entry.purchases.length]), [["alice", "group:2", 2], ["bob", "UNVERIFIED", 1]]);
});
