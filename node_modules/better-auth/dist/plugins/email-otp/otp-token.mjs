import { symmetricDecrypt, symmetricEncrypt } from "../../crypto/index.mjs";
import { constantTimeEqual } from "../../crypto/buffer.mjs";
import { generateRandomString } from "../../crypto/random.mjs";
import { createOrFindVerification } from "../../db/verification.mjs";
import { getDate } from "../../utils/date.mjs";
import { defaultKeyHasher, splitAtLastColon } from "./utils.mjs";
// src/plugins/email-otp/otp-token.ts
async function storeOTP(ctx, opts, otp) {
	if (opts.storeOTP === "encrypted") return await symmetricEncrypt({
		key: ctx.context.secretConfig,
		data: otp
	});
	if (opts.storeOTP === "hashed") return await defaultKeyHasher(otp);
	if (typeof opts.storeOTP === "object" && "hash" in opts.storeOTP) return await opts.storeOTP.hash(otp);
	if (typeof opts.storeOTP === "object" && "encrypt" in opts.storeOTP) return await opts.storeOTP.encrypt(otp);
	return otp;
}
async function verifyStoredOTP(ctx, opts, storedOtp, otp) {
	if (opts.storeOTP === "encrypted") {
		const decryptedOtp = await symmetricDecrypt({
			key: ctx.context.secretConfig,
			data: storedOtp
		});
		return constantTimeEqual(decryptedOtp, otp);
	}
	if (opts.storeOTP === "hashed") {
		const hashedOtp = await defaultKeyHasher(otp);
		return constantTimeEqual(hashedOtp, storedOtp);
	}
	if (typeof opts.storeOTP === "object" && "hash" in opts.storeOTP) {
		const hashedOtp = await opts.storeOTP.hash(otp);
		return constantTimeEqual(hashedOtp, storedOtp);
	}
	if (typeof opts.storeOTP === "object" && "decrypt" in opts.storeOTP) {
		const decryptedOtp = await opts.storeOTP.decrypt(storedOtp);
		return constantTimeEqual(decryptedOtp, otp);
	}
	return constantTimeEqual(otp, storedOtp);
}
/**
* Retrieves the plain-text OTP from a stored value.
* Returns `null` if the OTP is hashed and cannot be recovered.
*/
async function retrieveOTP(ctx, opts, storedOtp) {
	if (opts.storeOTP === "plain" || opts.storeOTP === void 0) return storedOtp;
	if (opts.storeOTP === "encrypted") return await symmetricDecrypt({
		key: ctx.context.secretConfig,
		data: storedOtp
	});
	if (typeof opts.storeOTP === "object" && "decrypt" in opts.storeOTP) return await opts.storeOTP.decrypt(storedOtp);
	return null;
}
/**
* Tries to reuse an existing unexpired OTP.
* Returns the plain-text OTP if reusable, `null` otherwise.
*/
async function tryReuseOTP(ctx, opts, identifier) {
	const existing = await ctx.context.internalAdapter.findVerificationValue(identifier);
	if (!existing || existing.expiresAt < /* @__PURE__ */ new Date()) return null;
	const [storedOtpValue, attempts] = splitAtLastColon(existing.value);
	const allowedAttempts = opts.allowedAttempts || 3;
	if (attempts && parseInt(attempts) >= allowedAttempts) return null;
	const plainOtp = await retrieveOTP(ctx, opts, storedOtpValue);
	if (!plainOtp) return null;
	return await ctx.context.internalAdapter.updateVerificationByIdentifier(identifier, { expiresAt: getDate(opts.expiresIn, "sec") }) ? plainOtp : null;
}
const defaultOTPGenerator = (options) => generateRandomString(options.otpLength ?? 6, "0-9");
async function issueOTP(ctx, opts, identifier, data) {
	const otp = opts.generateOTP(data, ctx) || defaultOTPGenerator(opts);
	const verification = {
		value: `${await storeOTP(ctx, opts, otp)}:0`,
		identifier,
		expiresAt: getDate(opts.expiresIn, "sec")
	};
	await ctx.context.internalAdapter.deleteVerificationByIdentifier(identifier);
	const stored = await createOrFindVerification(ctx, verification);
	if (!stored) return null;
	if (stored.value === verification.value) return otp;
	const reused = await tryReuseOTP(ctx, opts, identifier);
	if (reused) return reused;
	return await ctx.context.internalAdapter.updateVerificationByIdentifier(identifier, {
		value: verification.value,
		expiresAt: verification.expiresAt,
		createdAt: /* @__PURE__ */ new Date()
	}) ? otp : null;
}
export { defaultOTPGenerator, issueOTP, tryReuseOTP, verifyStoredOTP };
