// src/db/errors.ts
const UNIQUE_VIOLATION_CODES = /* @__PURE__ */ new Set([
	"11000",
	"11001",
	"1062",
	"2067",
	"23505",
	"2601",
	"2627",
	"ER_DUP_ENTRY",
	"ER_DUP_ENTRY_WITH_KEY_NAME",
	"ER_DUP_UNIQUE",
	"P2002",
	"SQLITE_CONSTRAINT_PRIMARYKEY",
	"SQLITE_CONSTRAINT_ROWID",
	"SQLITE_CONSTRAINT_UNIQUE"
]);
const NODE_SQLITE_KEY_ERRCODES = /* @__PURE__ */ new Set([1555, 2579]);
const UNIQUE_VIOLATION_MESSAGE_PATTERN = /unique(?: key)? constraint|duplicate (?:entry|key)|e11000/i;
const SQLITE_CONSTRAINT_MESSAGE_CODES = /* @__PURE__ */ new Set(["SQLITE_CONSTRAINT", "PROXY_ERROR"]);
const SQLITE_UNIQUE_MESSAGE_PATTERN = /UNIQUE constraint failed/;
function hasUniqueViolation(error, seen) {
	if (typeof error !== "object" || error === null || seen.has(error)) return false;
	seen.add(error);
	const { code, errcode, errno, number, message, cause } = error;
	if ([
		code,
		errcode,
		errno,
		number
	].some((identifier) => UNIQUE_VIOLATION_CODES.has(String(identifier))) || code === "ERR_SQLITE_ERROR" && typeof errcode === "number" && NODE_SQLITE_KEY_ERRCODES.has(errcode)) return true;
	if (typeof cause === "object" && cause !== null) return hasUniqueViolation(cause, seen);
	if (typeof message !== "string") return false;
	if (typeof code === "string" && SQLITE_CONSTRAINT_MESSAGE_CODES.has(code)) return SQLITE_UNIQUE_MESSAGE_PATTERN.test(message);
	if (code !== void 0 && code !== null) return false;
	return UNIQUE_VIOLATION_MESSAGE_PATTERN.test(message);
}
/** Follows `cause`, where ORMs such as Drizzle keep the driver error. */
function isUniqueViolation(error) {
	return hasUniqueViolation(error, /* @__PURE__ */ new Set());
}
export { isUniqueViolation };
