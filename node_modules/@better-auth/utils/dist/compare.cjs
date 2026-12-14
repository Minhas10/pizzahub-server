// src/compare.ts
/**
* loops over `expected.length` so timing never depends on input length
*
* @internal
*/
function constantTimeEqual(input, expected) {
	let difference = input.length ^ expected.length;
	for (let i = 0; i < expected.length; i++) difference |= input.charCodeAt(i) ^ expected.charCodeAt(i);
	return difference === 0;
}
exports.constantTimeEqual = constantTimeEqual;
