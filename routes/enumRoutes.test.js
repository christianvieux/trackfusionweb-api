import express from "express";
import { once } from "node:events";
import enumRoutes from "./enumRoutes.js";
import { uploadTrackSchema } from "../utils/trackUploadRequest.js";

test("both attribute endpoints expose the choices accepted for upload", async () => {
  const server = express().use(enumRoutes).listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const attributes = await (await fetch(base + "/trackAttributes")).json();
    for (const type of ["category", "genre", "mood"]) {
      const { values, allowMultiple } = attributes[type];
      expect(allowMultiple).toBe(type !== "category");
      expect(await (await fetch(base + "/" + type)).json()).toEqual(values);
      for (const value of values) {
        const { error } = uploadTrackSchema.validate({
          name: "Fixture", trackUrl: { key: "uploads/7/song.wav" }, [type]: value,
        });
        expect(error).toBeUndefined();
      }
    }
    expect((await fetch(base + "/constructor")).status).toBe(400);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
