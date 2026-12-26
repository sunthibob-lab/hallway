// Safari 14 and 15.0–15.3 don't have .at(), which this app and its libraries use.
for (const type of [Array, String] as { prototype: any }[]) {
  if (!type.prototype.at) {
    Object.defineProperty(type.prototype, 'at', {
      configurable: true,
      writable: true,
      value(this: ArrayLike<unknown>, n: number) {
        const i = Math.trunc(n) || 0
        return this[i < 0 ? this.length + i : i]
      },
    })
  }
}
export {}
