package de.wortmann.aas2cdweb;

import java.util.concurrent.ConcurrentHashMap;

/**
 * Allows one translation per client and time window. The state lives in the memory of one
 * server instance: with several Cloud Run instances a client can at worst get one translation
 * per instance and window, which is still a hard upper bound.
 */
final class RateLimiter {

  /** Above this many tracked clients, entries whose window has passed are dropped. */
  private static final int CLEANUP_THRESHOLD = 10_000;

  private final long windowMillis;
  private final ConcurrentHashMap<String, Long> lastAccepted = new ConcurrentHashMap<>();

  RateLimiter(long windowMillis) {
    this.windowMillis = windowMillis;
  }

  long windowMillis() {
    return windowMillis;
  }

  /**
   * Records a request of the client if its window has passed.
   *
   * @param client key of the client, e.g. its IP address
   * @return 0 if the request is accepted, else the milliseconds until the next one is
   */
  long tryAcquire(String client) {
    if (windowMillis <= 0) {
      return 0;
    }
    long now = System.currentTimeMillis();
    long[] wait = {0};
    lastAccepted.compute(client, (key, last) -> {
      if (last != null && now - last < windowMillis) {
        wait[0] = windowMillis - (now - last);
        return last;
      }
      return now;
    });
    if (wait[0] == 0 && lastAccepted.size() > CLEANUP_THRESHOLD) {
      lastAccepted.values().removeIf(last -> now - last >= windowMillis);
    }
    return wait[0];
  }
}
