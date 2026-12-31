import test from "node:test";
import assert from "node:assert/strict";

const { usableTiming, fmtSeconds, STARTUP_MAX_MS } = await import("../utils/startupPure.ts");

test("chrono de démarrage : mesures plausibles conservées", () => {
  assert.deepEqual(usableTiming({ code: 900, ready: 1400, home: 1700 }), { code: 900, ready: 1400, home: 1700 });
  assert.equal(fmtSeconds(1440), "1.4 s");
});

test("chrono de démarrage : processus déjà en mémoire ou connexion tardive", () => {
  assert.equal(usableTiming({ code: 100, ready: STARTUP_MAX_MS + 1 }), null);
  assert.equal(usableTiming({ code: 900 }), null);
  assert.deepEqual(usableTiming({ code: 900, ready: 1400, home: 600_000 }), { code: 900, ready: 1400 });
});
