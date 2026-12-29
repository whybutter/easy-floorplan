import { describe, expect, it, vi } from "vitest";
import { isMediaSource, MediaSourceResolver, RESOLVE_REFRESH_MS, RESOLVE_RETRY_MS } from "./media-source";

const ID = "media-source://media_source/local/micasa/base.webp";

function fakeHass(answer: (id: string, n: number) => Promise<unknown>) {
  let n = 0;
  const callWS = vi.fn((msg: { type: string; media_content_id?: string }) => answer(msg.media_content_id!, n++));
  return { callWS: callWS as never as <T>(m: { type: string }) => Promise<T>, spy: callWS };
}

describe("media-source resolver", () => {
  it("passes plain URLs through untouched and knows a media-source URL", () => {
    const r = new MediaSourceResolver();
    expect(r.resolve("/local/a.jpg", undefined)).toBe("/local/a.jpg");
    expect(r.resolve(undefined, undefined)).toBeUndefined();
    expect(isMediaSource(ID)).toBe(true);
    expect(isMediaSource("/local/a.jpg")).toBe(false);
  });

  it("draws nothing until resolved, then the signed URL; asks Home Assistant once", async () => {
    const r = new MediaSourceResolver();
    const h = fakeHass(async (id, n) => ({ url: `/media/local/micasa/base.webp?authSig=s${n}`, mime_type: "image/webp", id }));
    const changed = vi.fn();
    expect(r.resolve(ID, h, changed)).toBeUndefined();
    expect(h.spy).toHaveBeenCalledWith({ type: "media_source/resolve_media", media_content_id: ID });
    // A second render before the answer does not ask again.
    expect(r.resolve(ID, h, changed)).toBeUndefined();
    await r.settled();
    expect(changed).toHaveBeenCalledTimes(1);
    expect(r.resolve(ID, h)).toBe("/media/local/micasa/base.webp?authSig=s0");
    expect(r.resolve(ID, h)).toBe("/media/local/micasa/base.webp?authSig=s0");
    expect(h.spy).toHaveBeenCalledTimes(1);
  });

  it("re-resolves before the signature expires, keeping the old URL meanwhile", async () => {
    let now = 1_000_000;
    const r = new MediaSourceResolver(() => now);
    const h = fakeHass(async (_id, n) => ({ url: `/media/x?authSig=s${n}` }));
    r.resolve(ID, h);
    await r.settled();
    now += RESOLVE_REFRESH_MS - 1;
    expect(r.resolve(ID, h)).toBe("/media/x?authSig=s0");
    expect(h.spy).toHaveBeenCalledTimes(1);
    now += 1;
    const changed = vi.fn();
    expect(r.resolve(ID, h, changed)).toBe("/media/x?authSig=s0");
    expect(h.spy).toHaveBeenCalledTimes(2);
    await r.settled();
    expect(changed).toHaveBeenCalledTimes(1);
    expect(r.resolve(ID, h)).toBe("/media/x?authSig=s1");
  });

  it("after a failure draws nothing and waits before trying again", async () => {
    let now = 0;
    const r = new MediaSourceResolver(() => now);
    let fail = true;
    const h = fakeHass(async () => {
      if (fail) throw { code: "resolve_media_failed" };
      return { url: "/media/ok" };
    });
    const changed = vi.fn();
    r.resolve(ID, h, changed);
    await r.settled();
    expect(changed).toHaveBeenCalledTimes(1);
    expect(r.resolve(ID, h)).toBeUndefined();
    expect(h.spy).toHaveBeenCalledTimes(1);
    fail = false;
    now += RESOLVE_RETRY_MS;
    r.resolve(ID, h);
    await r.settled();
    expect(r.resolve(ID, h)).toBe("/media/ok");
  });

  it("waits for a hass that can call the websocket", async () => {
    const r = new MediaSourceResolver();
    expect(r.resolve(ID, undefined)).toBeUndefined();
    expect(r.resolve(ID, {})).toBeUndefined();
    const h = fakeHass(async () => ({ url: "/media/y" }));
    r.resolve(ID, h);
    await r.settled();
    expect(r.resolve(ID, h)).toBe("/media/y");
  });

  it("treats an answer without a URL as a failure", async () => {
    const r = new MediaSourceResolver();
    const h = fakeHass(async () => ({ mime_type: "image/webp" }));
    r.resolve(ID, h);
    await r.settled();
    expect(r.resolve(ID, h)).toBeUndefined();
  });
});
