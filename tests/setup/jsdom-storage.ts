/**
 * jsdom 环境下补齐 localStorage / sessionStorage。
 *
 * 主题与语言偏好都存在 localStorage 里，而当前 vitest 的 jsdom 环境没有
 * 暴露这两个对象，导致相关模块在 import 阶段就崩在 localStorage.getItem 上。
 * 这里只在缺失时补一个内存实现，不影响浏览器里的真实行为。
 */
if (typeof globalThis.localStorage === 'undefined') {
  const makeStore = () => {
    const map = new Map<string, string>();
    return {
      getItem: (key: string) => (map.has(key) ? map.get(key)! : null),
      setItem: (key: string, value: string) => {
        map.set(key, String(value));
      },
      removeItem: (key: string) => {
        map.delete(key);
      },
      clear: () => {
        map.clear();
      },
      key: (index: number) => Array.from(map.keys())[index] ?? null,
      get length() {
        return map.size;
      },
    };
  };

  Object.defineProperty(globalThis, 'localStorage', {
    value: makeStore(),
    writable: true,
    configurable: true,
  });
  Object.defineProperty(globalThis, 'sessionStorage', {
    value: makeStore(),
    writable: true,
    configurable: true,
  });
}
