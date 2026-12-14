Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
let node_crypto = require("node:crypto");
// src/password.node.ts
const config = {
	N: 16384,
	r: 16,
	p: 1,
	dkLen: 64
};
function generateKey(password, salt) {
	return new Promise((resolve, reject) => {
		(0, node_crypto.scrypt)(password.normalize("NFKC"), salt, config.dkLen, {
			N: config.N,
			r: config.r,
			p: config.p,
			maxmem: 128 * config.N * config.r * 2
		}, (err, key) => {
			if (err) reject(err);
			else resolve(key);
		});
	});
}
async function hashPassword(password) {
	const salt = (0, node_crypto.randomBytes)(16).toString("hex");
	return `${salt}:${(await generateKey(password, salt)).toString("hex")}`;
}
async function verifyPassword(hash, password) {
	const [salt, key] = hash.split(":");
	if (!salt || !key) throw new Error("Invalid password hash");
	const targetKey = await generateKey(password, salt);
	const actual = new TextEncoder().encode(targetKey.toString("hex"));
	const expected = new TextEncoder().encode(key);
	if (actual.byteLength !== expected.byteLength) return false;
	return (0, node_crypto.timingSafeEqual)(actual, expected);
}
exports.hashPassword = hashPassword;
exports.verifyPassword = verifyPassword;
