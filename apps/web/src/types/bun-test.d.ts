// 最小 ambient 声明：apps/web 未安装 @types/bun（不新增依赖），
// 仅为了 let web 单测重新参与 tsc / next build 类型检查。
declare module "bun:test" {
  export function describe(label: string, fn: () => void): void;
  export function test(label: string, fn: () => void | Promise<void>): void;

  export interface Expectation<T> {
    toBe(expected: T): void;
    toEqual(expected: unknown): void;
    toMatchObject(expected: unknown): void;
    toBeUndefined(): void;
    toBeDefined(): void;
    toBeNull(): void;
    toBeTruthy(): void;
    toBeFalsy(): void;
    toContain(expected: unknown): void;
    toHaveLength(expected: number): void;
    toBeGreaterThan(expected: number): void;
    toBeLessThan(expected: number): void;
    toBeCloseTo(expected: number, precision?: number): void;
    toThrow(expected?: unknown): void;
    not: Expectation<T>;
  }

  export function expect<T>(actual: T): Expectation<T>;
}
