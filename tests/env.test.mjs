/** The standalone inline parser follows exactly the web suite's integer vectors. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import vm from "node:vm";
import { invalidIntegers, validIntegers } from "./env-contract-vectors.mjs";

const source = readFileSync(new URL("../server.mjs", import.meta.url), "utf8");
const start = source.indexOf("function parsePositiveInteger(");
const end = source.indexOf("\n}\n", start) + 2;
assert.ok(start >= 0 && end > start);
const parse = vm.runInNewContext(`${source.slice(start, end)};parsePositiveInteger`, {
  Number,
  Error,
});
describe("shared integer contract", () => {
  for (const [value, expected] of validIntegers)
    it(`accepts decimal/default ${JSON.stringify(value)}`, () =>
      assert.equal(parse(value, 10, "AGENT_PORT", 65535), expected));
  for (const value of [...invalidIntegers, "65536"])
    it(`rejects ${JSON.stringify(value)}`, () =>
      assert.throws(() => parse(value, 10, "AGENT_PORT", 65535), /AGENT_PORT must be an integer/));
  it("refuses malformed startup input without logging its value", () => {
    const result = spawnSync(process.execPath, ["server.mjs"], {
      encoding: "utf8",
      timeout: 5000,
      env: { PATH: process.env.PATH ?? "", AGENT_PORT: "PRIVATE_INPUT_VALUE" },
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /AGENT_PORT must be an integer/);
    assert.doesNotMatch(result.stderr, /PRIVATE_INPUT_VALUE/);
  });
});
