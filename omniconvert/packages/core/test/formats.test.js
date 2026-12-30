import assert from "node:assert/strict";
import { test } from "node:test";
import { detectType } from "../dist/index.js";

test("detects the added formats by content", () => {
  for (const [head, type] of [["GIF89a", "gif"], ["II*\0", "tiff"], ["{\\rtf1", "rtf"], ["%PDF-1.7", "pdf"]])
    assert.equal(detectType(Buffer.from(head.padEnd(512, " "), "latin1")), type);
});
