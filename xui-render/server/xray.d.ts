// Type declarations for ./xray.js (ported x-ui link-generation code, plain JS).
// The runtime implementation lives in xray.js; this file only gives tsc its shape.

export declare class DBInbound {
  constructor(data: Record<string, unknown> | null);
  id: number;
  port: number;
  protocol: string;
  remark: string;
  speedIp: string;
  speedPort: number;
  listen: string;
  hasLink(): boolean;
  genLink(): string;
  genSpeedLink(): string;
}

export declare const Protocols: Record<string, string>;
export declare const VmessMethods: Record<string, string>;
export declare const SSMethods: Record<string, string>;
export declare const ObjectUtil: {
  isEmpty(value: unknown): boolean;
  isArrEmpty(arr: unknown): boolean;
  clone(obj: unknown): unknown;
  cloneProps(target: Record<string, unknown>, source: Record<string, unknown> | null): void;
  equals(a: unknown, b: unknown): boolean;
};
export declare const RandomUtil: {
  randomUUID(): string;
  randomIntRange(min: number, max: number): number;
  randomSeq(length: number): string;
  randomMTSecret(): string;
};
export declare const Inbound: unknown;

export default DBInbound;
