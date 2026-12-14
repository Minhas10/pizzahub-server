import { getWebcryptoSubtle } from "./index.mjs";
import { toBufferSource } from "./bytes.mjs";
// src/rsa.ts
const algorithmByUsage = {
	encrypt: "RSA-OAEP",
	decrypt: "RSA-OAEP",
	sign: "RSA-PSS",
	verify: "RSA-PSS"
};
const keyPairGenerator = (name, usages) => async (modulusLength = 2048, hash = "SHA-256") => {
	return await getWebcryptoSubtle().generateKey({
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
		return await getWebcryptoSubtle().exportKey(format, key);
	},
	importKey: async (key, usage = "encrypt", hash = "SHA-256") => {
		return await getWebcryptoSubtle().importKey("jwk", key, {
			name: algorithmByUsage[usage],
			hash: { name: hash }
		}, key.ext ?? true, [usage]);
	},
	encrypt: async (key, data) => {
		return await getWebcryptoSubtle().encrypt({ name: "RSA-OAEP" }, key, toBufferSource(data));
	},
	decrypt: async (key, data) => {
		return await getWebcryptoSubtle().decrypt({ name: "RSA-OAEP" }, key, toBufferSource(data));
	},
	sign: async (key, data, saltLength = 32) => {
		return await getWebcryptoSubtle().sign({
			name: "RSA-PSS",
			saltLength
		}, key, toBufferSource(data));
	},
	verify: async (key, { signature, data, saltLength = 32 }) => {
		return await getWebcryptoSubtle().verify({
			name: "RSA-PSS",
			saltLength
		}, key, toBufferSource(signature), toBufferSource(data));
	}
};
export { rsa };
