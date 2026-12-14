import { RSAHash, RSAModulusLength } from "./type.cjs";
type ExportFormat = "jwk" | "spki" | "pkcs8";
declare const algorithmByUsage: {
  readonly encrypt: "RSA-OAEP";
  readonly decrypt: "RSA-OAEP";
  readonly sign: "RSA-PSS";
  readonly verify: "RSA-PSS";
};
declare const rsa: {
  generateKeyPair: (modulusLength?: RSAModulusLength, hash?: RSAHash) => Promise<CryptoKeyPair>;
  generateSigningKeyPair: (modulusLength?: RSAModulusLength, hash?: RSAHash) => Promise<CryptoKeyPair>;
  exportKey: <E extends ExportFormat>(key: CryptoKey, format: E) => Promise<E extends "jwk" ? JsonWebKey : ArrayBuffer>;
  importKey: (key: JsonWebKey, usage?: keyof typeof algorithmByUsage, hash?: RSAHash) => Promise<CryptoKey>;
  encrypt: (key: CryptoKey, data: string | ArrayBuffer | ArrayBufferView) => Promise<ArrayBuffer>;
  decrypt: (key: CryptoKey, data: ArrayBuffer | ArrayBufferView) => Promise<ArrayBuffer>;
  sign: (key: CryptoKey, data: string | ArrayBuffer | ArrayBufferView, saltLength?: number) => Promise<ArrayBuffer>;
  verify: (key: CryptoKey, { signature, data, saltLength }: {
    signature: ArrayBuffer | ArrayBufferView | string;
    data: string | ArrayBuffer | ArrayBufferView | string;
    saltLength?: number;
  }) => Promise<boolean>;
};
export { rsa };