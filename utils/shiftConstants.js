// Leaf constants for the shift system — no requires, so any module in the
// shifts <-> infractions require cycle can read these at load time without
// hitting partially-initialized exports (the old `shifts.ON_DUTY_ROLE_ID`
// load-time read in infractions.js produced Node's "Accessing non-existent
// property ... inside circular dependency" warning and left both role IDs
// as `undefined` in STAFF_ROLE_IDS). utils/shifts.js re-exports these, so
// existing `shifts.ON_DUTY_ROLE_ID` consumers keep working.
module.exports = {
  ON_DUTY_ROLE_ID: '1459609014873620795',
  ON_BREAK_ROLE_ID: '1459609014873620794',
};
