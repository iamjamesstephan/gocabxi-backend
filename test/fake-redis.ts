/** In-memory stand-in for the ioredis calls the app makes, for e2e tests. */
export class FakeRedis {
  status = 'ready';
  private values = new Map<string, any>();
  private expiries = new Map<string, number>();

  private alive(key: string) {
    const at = this.expiries.get(key);
    if (at !== undefined && at <= Date.now()) {
      this.values.delete(key);
      this.expiries.delete(key);
    }
    return this.values.has(key);
  }

  async get(key: string) {
    return this.alive(key) ? String(this.values.get(key)) : null;
  }
  async set(
    key: string,
    value: string,
    mode?: 'EX',
    seconds?: number,
    flag?: 'NX',
  ) {
    if (flag === 'NX' && this.alive(key)) return null;
    this.values.set(key, value);
    if (mode === 'EX' && seconds) await this.expire(key, seconds);
    else this.expiries.delete(key);
    return 'OK';
  }
  async incr(key: string) {
    const next = (this.alive(key) ? Number(this.values.get(key)) : 0) + 1;
    this.values.set(key, next);
    return next;
  }
  async expire(key: string, seconds: number) {
    this.expiries.set(key, Date.now() + seconds * 1000);
    return 1;
  }
  async ttl(key: string) {
    if (!this.alive(key)) return -2;
    const at = this.expiries.get(key);
    return at === undefined ? -1 : Math.ceil((at - Date.now()) / 1000);
  }
  async del(...keys: string[]) {
    let removed = 0;
    for (const key of keys) {
      if (this.alive(key) && this.values.delete(key)) removed++;
      this.expiries.delete(key);
    }
    return removed;
  }
  async ping() {
    return 'PONG';
  }
  async quit() {
    this.status = 'end';
    return 'OK';
  }
  disconnect() {
    this.status = 'end';
  }
  on() {
    return this;
  }
}
