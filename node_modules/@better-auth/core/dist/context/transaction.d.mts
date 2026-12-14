import { DBAdapter, DBTransactionAdapter } from "../db/adapter/index.mjs";
import { BetterAuthOptions } from "../types/init-options.mjs";
import "../types/index.mjs";
import { AsyncLocalStorage } from "@better-auth/core/async_hooks";
type StoredAdapter = DBTransactionAdapter<BetterAuthOptions>;
type PendingHookFlags = {
  /**
   * Queued with its own `onError`, so it runs even after another hook failed.
   */
  handled?: boolean;
};
type PendingHook = ((() => Promise<void>) & PendingHookFlags) | ({
  run: () => Promise<void>;
} & PendingHookFlags);
type HookContext = {
  adapter: StoredAdapter;
  /**
   * Other copies of core share this store. Releases up to 1.7.27 queue and run
   * plain functions, and 1.7.28 queues and runs `{ run, handled }` objects.
   */
  pendingHooks: Array<PendingHook>;
  isTransactionActive: boolean;
};
/**
 * This is for internal use only. Most users should use `getCurrentAdapter` instead.
 *
 * It is exposed for advanced use cases where you need direct access to the AsyncLocalStorage instance.
 */
export declare const getCurrentDBAdapterAsyncLocalStorage: () => Promise<AsyncLocalStorage<HookContext>>;
export declare const getCurrentAdapter: <Options extends BetterAuthOptions = BetterAuthOptions>(fallback: DBTransactionAdapter<Options>) => Promise<DBTransactionAdapter<Options>>;
export declare const runWithAdapter: <R, Options extends BetterAuthOptions = BetterAuthOptions>(adapter: DBAdapter<Options>, fn: () => R) => Promise<R>;
/**
 * Runs `fn` in a transaction on `adapter`, joining the current one when
 * already inside it, then runs the hooks queued with
 * `queueAfterTransactionHook` once the work commits.
 *
 * When the adapter has no real transaction (`transaction: false`), writes are
 * applied as they happen and cannot roll back, so queued hooks also run when
 * `fn` throws. The original error is still rethrown; a hook failure on that
 * path goes to `onAfterCommitHookError`, or is logged when none is given.
 *
 * Otherwise, without `onAfterCommitHookError`, the first hook failure is
 * rethrown once the queue ends and later failures are logged. A failed hook
 * without `onError` skips the later hooks that have none.
 */
export declare const runWithTransaction: <R, Options extends BetterAuthOptions = BetterAuthOptions>(adapter: DBAdapter<Options>, fn: () => R, options?: {
  onAfterCommitHookError?: (error: unknown) => void | Promise<void>;
}) => Promise<R>;
/**
 * Queue a hook to be executed after the current transaction commits.
 * If not in a transaction, the hook will execute immediately.
 *
 * When the adapter has no real transaction (`transaction: false`), the hook
 * also runs if the surrounding work fails, since its writes were kept.
 *
 * A hook queued with `onError` also runs when an earlier queued hook failed.
 */
export declare const queueAfterTransactionHook: (hook: () => Promise<void>, options?: {
  /** Handles a queued hook failure after the surrounding work has committed. */
  onError?: (error: unknown) => void | Promise<void>;
}) => Promise<void>;
export {};