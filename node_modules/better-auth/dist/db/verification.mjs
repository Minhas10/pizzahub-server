import { getStorageOption, processIdentifier } from "./verification-token-storage.mjs";
import { encodeDeterministicId, isUniqueViolation } from "@better-auth/core/db/internal";
import { createHash } from "@better-auth/utils/hash";
// src/db/verification.ts
/**
* Creates a verification value, or returns the one a concurrent request stored
* first. When verification is stored in the database, the default or `"uuid"`
* id strategy derives the id from the stored `identifier`, so the primary key
* keeps one row per identifier even though the schema does not make
* `identifier` unique. Secondary-only storage is keyed by identifier and does
* not use a derived id. Resolves to `null` when a `verification.create.before`
* hook vetoes the create.
*/
async function createOrFindVerification(ctx, data) {
	const { internalAdapter } = ctx.context;
	const id = await deriveVerificationId(ctx, data.identifier);
	return internalAdapter.createVerificationValue(id ? {
		...data,
		id
	} : data).catch(async (error) => {
		if (!isUniqueViolation(error)) throw error;
		const existing = await internalAdapter.findVerificationValue(data.identifier);
		if (!existing) throw error;
		return existing;
	});
}
async function deriveVerificationId(ctx, identifier) {
	const { options } = ctx.context;
	const generateId = options.advanced?.database?.generateId;
	if (generateId !== void 0 && generateId !== "uuid") return void 0;
	if (options.secondaryStorage && !options.verification?.storeInDatabase) return;
	const storedIdentifier = await processIdentifier(identifier, getStorageOption(identifier, options.verification?.storeIdentifier));
	const digest = await createHash("SHA-256").digest(new TextEncoder().encode(`verification:${storedIdentifier}`));
	return encodeDeterministicId(new Uint8Array(digest).slice(0, 24), options, {
		adapter: ctx.context.adapter,
		model: "verification"
	});
}
/**
* Writes a consumed verification value back, such as a code with one more
* failed attempt, unless a value issued after the consume already holds the
* identifier. Returns the stored value, which is the newer one when this
* write yields, or `null` when a `verification.create.before` hook vetoes it.
*
* The consume removes every value under the stored identifier, so a live value
* found there was issued after it. A row under the plain identifier, left from
* before `storeIdentifier` hashing, is not. Neither storage offers a
* conditional write for every id strategy, so a value issued between this read
* and the write can still be replaced.
*/
async function restoreVerification(ctx, data) {
	const { internalAdapter, options } = ctx.context;
	const [issued, storedIdentifier] = await Promise.all([internalAdapter.findVerificationValue(data.identifier), processIdentifier(data.identifier, getStorageOption(data.identifier, options.verification?.storeIdentifier))]);
	if (issued && issued.identifier === storedIdentifier && new Date(issued.expiresAt).getTime() > Date.now()) return issued;
	return createOrFindVerification(ctx, data);
}
export { createOrFindVerification, restoreVerification };
