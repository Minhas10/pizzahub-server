import { runtimeSchemaCheckFor } from "../db/schema-check.mjs";
import { logger } from "../env/logger.mjs";
import { __getBetterAuthGlobal } from "./global.mjs";
import { getAsyncLocalStorage } from "@better-auth/core/async_hooks";
// src/context/transaction.ts
const runPendingHook = (hook) => typeof hook === "function" ? hook() : hook.run();
const ensureAsyncStorage = async () => {
	const betterAuthGlobal = __getBetterAuthGlobal();
	const existing = betterAuthGlobal.context.adapterAsyncStorage;
	if (existing) return existing;
	const AsyncLocalStorage = await getAsyncLocalStorage();
	betterAuthGlobal.context.adapterAsyncStorage ??= new AsyncLocalStorage();
	return betterAuthGlobal.context.adapterAsyncStorage;
};
/**
* This is for internal use only. Most users should use `getCurrentAdapter` instead.
*
* It is exposed for advanced use cases where you need direct access to the AsyncLocalStorage instance.
*/
const getCurrentDBAdapterAsyncLocalStorage = async () => {
	return ensureAsyncStorage();
};
const getCurrentAdapter = async (fallback) => {
	return ensureAsyncStorage().then((als) => {
		return als.getStore()?.adapter || fallback;
	}).catch(() => {
		return fallback;
	});
};
const runWithAdapter = async (adapter, fn) => {
	let called = false;
	return ensureAsyncStorage().then(async (als) => {
		called = true;
		const pendingHooks = [];
		let result;
		let error;
		let hasError = false;
		try {
			result = await als.run({
				adapter,
				pendingHooks,
				isTransactionActive: false
			}, fn);
		} catch (err) {
			error = err;
			hasError = true;
		}
		for (const hook of pendingHooks) await runPendingHook(hook);
		if (hasError) throw error;
		return result;
	}).catch((err) => {
		if (!called) return fn();
		throw err;
	});
};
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
const runWithTransaction = async (adapter, fn, options) => {
	let called = false;
	return ensureAsyncStorage().then(async (als) => {
		called = true;
		if (als.getStore()?.isTransactionActive) return fn();
		const pendingSchemaCheck = runtimeSchemaCheckFor(adapter)?.();
		if (pendingSchemaCheck) await pendingSchemaCheck;
		let pendingHooks = [];
		let result;
		let error;
		let hasError = false;
		try {
			result = await adapter.transaction(async (trx) => {
				pendingHooks = [];
				return als.run({
					adapter: trx,
					pendingHooks,
					isTransactionActive: true
				}, fn);
			});
		} catch (e) {
			hasError = true;
			error = e;
		}
		const runPendingHooks = async (unhandledErrors) => {
			const failures = [];
			let skipUnhandled = false;
			for (const hook of pendingHooks) {
				const handled = hook.handled === true;
				if (skipUnhandled && !handled) continue;
				try {
					await runPendingHook(hook);
				} catch (hookError) {
					if (!options?.onAfterCommitHookError) {
						if (unhandledErrors === "throw") {
							failures.push(hookError);
							skipUnhandled ||= !handled;
							continue;
						}
						try {
							logger.error("Failed to run an after-commit hook for work that could not roll back", hookError);
						} catch {}
						continue;
					}
					try {
						await options.onAfterCommitHookError(hookError);
					} catch {}
				}
			}
			if (!failures.length) return;
			for (const failure of failures.slice(1)) try {
				logger.error("Failed to run an after-commit hook", failure);
			} catch {}
			throw failures[0];
		};
		if (hasError) {
			if (adapter.options?.adapterConfig.transaction === false) await runPendingHooks("log");
			throw error;
		}
		await runPendingHooks("throw");
		return result;
	}).catch((err) => {
		if (!called) return fn();
		throw err;
	});
};
/**
* Queue a hook to be executed after the current transaction commits.
* If not in a transaction, the hook will execute immediately.
*
* When the adapter has no real transaction (`transaction: false`), the hook
* also runs if the surrounding work fails, since its writes were kept.
*
* A hook queued with `onError` also runs when an earlier queued hook failed.
*/
const queueAfterTransactionHook = async (hook, options) => {
	const executeHook = async () => {
		try {
			await hook();
		} catch (error) {
			if (!options?.onError) throw error;
			await options.onError(error);
		}
	};
	let storage;
	try {
		storage = await ensureAsyncStorage();
	} catch {
		return executeHook();
	}
	const store = storage.getStore();
	if (!store?.isTransactionActive) return executeHook();
	store.pendingHooks.push(Object.assign(executeHook, {
		run: executeHook,
		handled: !!options?.onError
	}));
};
export { getCurrentAdapter, getCurrentDBAdapterAsyncLocalStorage, queueAfterTransactionHook, runWithAdapter, runWithTransaction };
