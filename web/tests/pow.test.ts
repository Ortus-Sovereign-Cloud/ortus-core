import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { leadingZeros, sha256, solve, solves } from "../src/pow.js";

const hex = (words: Uint32Array) =>
  Array.from(words, (w) => w.toString(16).padStart(8, "0")).join("");

describe("the proof of work", () => {
  it("hashes as SHA-256 does, at every length around a block", () => {
    for (const length of [0, 1, 55, 56, 63, 64, 65, 119, 120, 200]) {
      const text = "x".repeat(length);
      const expected = createHash("sha256").update(text).digest("hex");
      expect(hex(sha256(new TextEncoder().encode(text)))).toBe(expected);
    }
  });

  it("counts leading zero bits across words", () => {
    expect(leadingZeros(new Uint32Array([0, 0x0fffffff]), 36)).toBe(true);
    expect(leadingZeros(new Uint32Array([0, 0x1fffffff]), 36)).toBe(false);
    expect(leadingZeros(new Uint32Array([0x00ffffff]), 8)).toBe(true);
    expect(leadingZeros(new Uint32Array([0x01ffffff]), 8)).toBe(false);
  });

  it("finds a nonce the server would take", async () => {
    const nonce = await solve("a1b2c3d4", 12);
    expect(solves("a1b2c3d4", nonce, 12)).toBe(true);
    const digest = createHash("sha256").update(`a1b2c3d4:${nonce}`).digest();
    expect(digest[0]).toBe(0);
    expect(digest[1]! >> 4).toBe(0);
  });
});
