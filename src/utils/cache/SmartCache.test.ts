import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { SmartCache } from "./SmartCache";

afterEach(() => {
  vi.useRealTimers();
});

describe("SmartCache", () => {
  it("expires based on creation time even when accessed repeatedly", () => {
    vi.useFakeTimers();
    const cache = new SmartCache<string, number>({ maxSize: 10, ttl: 5000 });
    cache.set("a", 1);

    vi.advanceTimersByTime(3000);
    expect(cache.get("a")).toBe(1);

    vi.advanceTimersByTime(3000);
    expect(cache.get("a")).toBeNull();
  });

  it("supports sliding TTL mode for long-lived entries", () => {
    vi.useFakeTimers();
    const cache = new SmartCache<string, number>({
      maxSize: 10,
      ttl: 5000,
      ttlMode: "sliding",
    });
    cache.set("a", 1);

    vi.advanceTimersByTime(3000);
    expect(cache.get("a")).toBe(1);

    vi.advanceTimersByTime(3000);
    expect(cache.get("a")).toBe(1);

    vi.advanceTimersByTime(6000);
    expect(cache.get("a")).toBeNull();
  });

  it("reclaims expired popular entries before evicting fresh results", () => {
    vi.useFakeTimers();
    const cache = new SmartCache<string, number>({ maxSize: 2, cleanupThreshold: 1, ttl: 100 });
    cache.set("popular", 1);
    cache.get("popular");
    vi.advanceTimersByTime(80);
    cache.set("fresh", 2);
    vi.advanceTimersByTime(40);
    cache.set("next", 3);
    expect(cache.get("fresh")).toBe(2);
    expect(cache.size).toBe(2);
  });
});
