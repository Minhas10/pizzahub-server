import { NumberTypedArray, TypedArray, Uint8Array_ } from "./type.mjs";
declare const hex: {
  encode: (data: string | ArrayBuffer | NumberTypedArray) => string;
  decode: (data: string | ArrayBuffer | TypedArray) => string;
  toBytes: (data: string) => Uint8Array_;
};
export { hex };