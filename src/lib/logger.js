const LEVELS = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  silent: 100
};

/**
 * Tiny dependency-free structured logger.
 * Supports pretty (human readable) and JSON (production) output.
 */
export function createLogger({ level = 'info', format = 'pretty', stream = process.stdout, bindings = {} } = {}) {
  const threshold = LEVELS[level] ?? LEVELS.info;
  const isJson = format === 'json';

  function write(lvl, msg, meta) {
    if (LEVELS[lvl] < threshold) return;
    const time = new Date().toISOString();
    const extra = meta && typeof meta === 'object' ? meta : undefined;
    if (isJson) {
      stream.write(JSON.stringify({ time, level: lvl, msg, ...bindings, ...extra }) + '\n');
      return;
    }
    const merged = { ...bindings, ...extra };
    const suffix = Object.keys(merged).length > 0 ? ' ' + JSON.stringify(merged) : '';
    stream.write(`${time} ${lvl.toUpperCase().padEnd(5)} ${msg}${suffix}\n`);
  }

  return {
    level,
    debug: (msg, meta) => write('debug', msg, meta),
    info: (msg, meta) => write('info', msg, meta),
    warn: (msg, meta) => write('warn', msg, meta),
    error: (msg, meta) => write('error', msg, meta),
    child: (extraBindings = {}) =>
      createLogger({ level, format, stream, bindings: { ...bindings, ...extraBindings } })
  };
}

export function silentLogger() {
  return createLogger({ level: 'silent' });
}
