/**
 * Pictures behind Home Assistant's login: `media-source://` URLs.
 *
 * Everything in /config/www is served at /local/ to anyone who can reach the
 * instance, logged in or not, so a photo-real render of someone's home does
 * not belong there. The media folder does: HA serves it only on a signed URL,
 * which the websocket command `media_source/resolve_media` hands out to a
 * logged-in frontend. The card accepts `media-source://…` wherever a floor
 * takes a picture (image, imageDark, light layers, overlays) and swaps in the
 * signed URL at runtime.
 *
 * Core (homeassistant/components/media_source/http.py) answers with
 * `{ url, mime_type }`, the URL relative to the instance (`/media/…?authSig=…`)
 * and signed for CONTENT_AUTH_EXPIRY_TIME, 24 hours. The command takes an
 * `expires` field, but the handler ignores it, so the card does not send one;
 * like the HA frontend (src/data/media_source.ts) it keeps a resolved URL for
 * 23 hours. Resolving again yields a new signature, which defeats the
 * browser's cache, so a URL is never re-resolved on an ordinary render, only
 * once it is about to expire.
 */

export const MEDIA_SOURCE_PREFIX = "media-source://";

/** How long a signed URL is used before it is resolved again (core signs for 24 h). */
export const RESOLVE_REFRESH_MS = 23 * 60 * 60 * 1000;
/** After a failed resolve, how long before trying again (not on every render). */
export const RESOLVE_RETRY_MS = 60 * 1000;

export function isMediaSource(url: unknown): url is string {
  return typeof url === "string" && url.startsWith(MEDIA_SOURCE_PREFIX);
}

/** The slice of `hass` the resolver needs. */
export interface MediaSourceHass {
  callWS?: <T>(msg: { type: string; [key: string]: unknown }) => Promise<T>;
}

interface Entry {
  url?: string;
  resolvedAt?: number;
  failedAt?: number;
  pending?: Promise<void>;
  /** Called once a resolve settles, so the cards that asked can draw. */
  waiters: Set<() => void>;
}

export class MediaSourceResolver {
  private readonly _entries = new Map<string, Entry>();
  constructor(private readonly _now: () => number = () => Date.now()) {}

  /**
   * The URL to draw for `url` right now. Plain URLs come back unchanged. A
   * media-source URL comes back signed once it has been resolved, and as
   * undefined until then (draw nothing: no broken-image flash); `onChange`
   * runs when the answer arrives. An expiring URL is still returned while its
   * replacement is fetched, so a picture never blinks out for a refresh.
   */
  resolve(url: string | undefined, hass: MediaSourceHass | undefined, onChange?: () => void): string | undefined {
    if (!url) return undefined;
    if (!isMediaSource(url)) return url;
    let e = this._entries.get(url);
    if (!e) {
      e = { waiters: new Set() };
      this._entries.set(url, e);
    }
    const now = this._now();
    const stale = e.resolvedAt === undefined || now - e.resolvedAt >= RESOLVE_REFRESH_MS;
    const mayRetry = e.failedAt === undefined || now - e.failedAt >= RESOLVE_RETRY_MS;
    if (stale && mayRetry && !e.pending && typeof hass?.callWS === "function") {
      if (onChange) e.waiters.add(onChange);
      this._start(url, e, hass);
    } else if (onChange && (e.pending || e.url === undefined)) {
      e.waiters.add(onChange);
    }
    return e.url;
  }

  private _start(url: string, e: Entry, hass: MediaSourceHass): void {
    let call: Promise<{ url?: unknown }>;
    try {
      call = hass.callWS!<{ url?: unknown }>({ type: "media_source/resolve_media", media_content_id: url });
    } catch (err) {
      call = Promise.reject(err);
    }
    e.pending = Promise.resolve(call).then(
      (res) => {
        if (typeof res?.url !== "string" || !res.url) throw new Error("no url");
        e.url = res.url;
        e.resolvedAt = this._now();
        e.failedAt = undefined;
      },
    ).catch(() => {
      // Keep an older signed URL if there is one: it may still be valid,
      // and a picture already loaded stays loaded either way.
      e.failedAt = this._now();
    }).finally(() => {
      e.pending = undefined;
      const waiters = [...e.waiters];
      e.waiters.clear();
      for (const w of waiters) {
        try { w(); } catch { /* one card's failure must not stop the others */ }
      }
    });
  }

  /** Settles once every resolve in flight has (for tests). */
  async settled(): Promise<void> {
    await Promise.all([...this._entries.values()].map((e) => e.pending).filter(Boolean));
  }
}

/** The card's shared resolver: every card on a dashboard asks once per picture. */
export const mediaSources = new MediaSourceResolver();
