// Optional: the 66 "standard" cases of the XRechnung test suite (https://github.com/itplr-kosit/xrechnung-testsuite).
// Set XRECHNUNG_TESTSUITE to a checkout's src/test/business-cases/standard to run it.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { nodeDeps, nodeValidator } from "./engines";
import { processFile } from "../src/core/pipeline";

const dir = process.env.XRECHNUNG_TESTSUITE;
describe.skipIf(!dir)("XRechnung test suite", () => {
  it("accepts every valid sample as-is and reports how many survive conversion", async () => {
    const v = await nodeValidator(), deps = await nodeDeps();
    const files = fs.readdirSync(dir!).filter((f) => f.endsWith(".xml")).sort();
    let asIs = 0, converted = 0;
    const failed: string[] = [];
    for (const f of files) {
      const bytes = new Uint8Array(fs.readFileSync(path.join(dir!, f)));
      const o = await processFile(f, bytes, "auto", v, deps);
      if (o.original?.accepted) asIs++; else failed.push(f);
      if (o.validation.accepted) converted++;
    }
    console.log(`as-is ${asIs}/${files.length}, after conversion ${converted}/${files.length}`);
    expect(failed).toEqual([]);
  }, 600000);
});
