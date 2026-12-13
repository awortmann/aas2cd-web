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
   * The line of a diagram, or of the input, an entry is about.
   *
   * @param diagram {@code cd} or {@code od} for the diagrams, {@code aas} for the input
   * @param line line in the diagram text or input, from 1
   * @param column column as MontiCore or aas2cd's input check reports it; -1 if unknown
   */
  record Location(String diagram, int line, int column) {}

  /**
   * One log entry.
   *
   * @param millis milliseconds since the request started
   * @param level severity
   * @param message the message
   * @param location the diagram line it is about; null if none
   */
  record Entry(long millis, Level level, String message, Location location) {}

  private final long start = System.nanoTime();
  private final List<Entry> entries = new ArrayList<>();

  /** Milliseconds since the request started. */
  long elapsed() {
    return (System.nanoTime() - start) / 1_000_000;
  }

  void add(Level level, String message) {
    add(level, message, null);
  }

  void add(Level level, String message, Location location) {
    entries.add(new Entry(elapsed(), level, message, location));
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
