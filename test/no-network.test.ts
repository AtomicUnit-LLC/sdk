import http from "node:http";
import https from "node:https";
import { expect, it } from "vitest";

it("keeps tests on this computer, whichever way they connect", async () => {
  await expect(fetch("https://example.com")).rejects.toMatchObject({ cause: { message: "Tests may not connect to example.com" } });
  for (const get of [http.get, https.get] as (typeof https.get)[]) {
    const url = get === http.get ? "http://192.0.2.1" : "https://192.0.2.1";
    await expect(new Promise((_, no) => get(url).on("error", no))).rejects.toThrow("Tests may not connect to 192.0.2.1");
  }
});
