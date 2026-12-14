import { SecondaryStorage } from "./type.mjs";
/**
 * Wraps a secondary storage so the errors it throws never carry the keys or
 * values it was called with.
 *
 * Keys include session tokens, and values hold cached sessions. Redis clients
 * attach them to errors: ioredis sets `error.command.args`, and Upstash writes
 * the whole command into `error.message`. Those errors reach the logger, user
 * error hooks, and server callers, so they are redacted where the storage call
 * fails. The error keeps its identity, name, and the rest of its message and
 * properties, except text that equals or contains an argument. When a secret
 * may remain somewhere it cannot be rewritten, such as a class instance or a
 * frozen object, the error is replaced with one that keeps its redacted
 * message, name, stack, primitive properties, command name, and cause.
 *
 * It guards against storage clients that put keys and values into their
 * errors, such as ioredis, node-redis, Upstash, and wrappers around them, not
 * against objects built to show the check something other than what a logger
 * reads.
 *
 * Reads, writes, property definitions, and spies act on the storage. Storage
 * methods cannot be made non-configurable through the wrapper, so freezing it
 * throws, and locking the storage itself keeps its methods redacted. Results,
 * including synchronous ones, are unchanged.
 */
export declare function redactSecondaryStorageErrors<T extends SecondaryStorage>(storage: T): T;