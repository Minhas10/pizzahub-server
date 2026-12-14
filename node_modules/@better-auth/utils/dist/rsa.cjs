Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
const require_index = require("./index.cjs");
const require_bytes = require("./bytes.cjs");
// src/rsa.ts
const algorithmByUsage = {
	encrypt: "RSA-OAEP",
	decrypt: "RSA-OAEP",
	sign: "RSA-PSS",
	verify: "RSA-PSS"
};
const keyPairGenerator = (name, usages) => async (modulusLength = 2048, hash = "SHA-256") => {
	return await require_index.getWebcryptoSubtle().generateKey({
		name,
		modulusLength,
		publicExponent: new Uint8Array([
			1,
			0,
			1
		]),
		hash: { name: hash }
	}, true, usages);
};
const rsa = {
	generateKeyPair: keyPairGenerator("RSA-OAEP", ["encrypt", "decrypt"]),
	generateSigningKeyPair: keyPairGenerator("RSA-PSS", ["sign", "verify"]),
	exportKey: async (key, format) => {
		return await require_index.getWebcryptoSubtle().exportKey(format, key);
	},
	importKey: async (key, usage = "encrypt", hash = "SHA-256") => {
		return await require_index.getWebcryptoSubtle().importKey("jwk", key, {
			name: algorithmByUsage[usage],
			hash: { name: hash }
		}, key.ext ?? true, [usage]);
	},
	encrypt: async (key, data) => {
		return await require_index.getWebcryptoSubtle().encrypt({ name: "RSA-OAEP" }, key, require_bytes.toBufferSource(data));
	},
	decrypt: async (key, data) => {
		return await require_index.getWebcryptoSubtle().decrypt({ name: "RSA-OAEP" }, key, require_bytes.toBufferSource(data));
	},
	sign: async (key, data, saltLength = 32) => {
		return await require_index.getWebcryptoSubtle().sign({
			name: "RSA-PSS",
			saltLength
		}, key, require_bytes.toBufferSource(data));
	},
	verify: async (key, { signature, data, saltLength = 32 }) => {
		return await require_index.getWebcryptoSubtle().verify({
			name: "RSA-PSS",
			saltLength
		}, key, require_bytes.toBufferSource(signature), require_bytes.toBufferSource(data));
	}
};
exports.rsa = rsa;
