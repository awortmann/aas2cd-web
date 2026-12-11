package de.wortmann.aas2cdweb;

import java.util.ArrayList;
import java.util.List;

/**
 * Log of one translation request. The web page filters the entries by level, so every entry is
 * kept, DEBUG included.
 */
final class RequestLog {

  /** Log levels, in increasing severity. */
  enum Level { DEBUG, INFO, WARN, ERROR }

  /**
   * One log entry.
   *
   * @param millis milliseconds since the request started
   * @param level severity
   * @param message the message
   */
  record Entry(long millis, Level level, String message) {}

  private final long start = System.nanoTime();
  private final List<Entry> entries = new ArrayList<>();

  /** Milliseconds since the request started. */
  long elapsed() {
    return (System.nanoTime() - start) / 1_000_000;
  }

  void add(Level level, String message) {
    entries.add(new Entry(elapsed(), level, message));
  }

  void debug(String message) {
    add(Level.DEBUG, message);
  }

  void info(String message) {
    add(Level.INFO, message);
  }

  void warn(String message) {
    add(Level.WARN, message);
  }

  void error(String message) {
    add(Level.ERROR, message);
  }

  List<Entry> entries() {
    return entries;
  }
}
