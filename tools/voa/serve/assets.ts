import index from "../web/index.html" with { type: "text" };
import styles from "../web/styles.css" with { type: "text" };
import app from "../web/app.js" with { type: "text" };
import threads from "../web/threads.js" with { type: "text" };
import manifest from "../web/manifest.webmanifest" with { type: "text" };
import serviceWorker from "../web/sw.js" with { type: "text" };
import icon from "../web/icon.svg" with { type: "text" };
import icon192 from "../web/icon-192.png" with { type: "file" };
import icon512 from "../web/icon-512.png" with { type: "file" };

export const assets = new Map<string, [string | Blob, string]>([
  ["/", [index, "text/html; charset=utf-8"]],
  ["/styles.css", [styles, "text/css; charset=utf-8"]],
  ["/app.js", [app, "text/javascript; charset=utf-8"]],
  ["/threads.js", [threads, "text/javascript; charset=utf-8"]],
  ["/manifest.webmanifest", [manifest, "application/manifest+json"]],
  ["/sw.js", [serviceWorker, "text/javascript; charset=utf-8"]],
  ["/icon.svg", [icon, "image/svg+xml"]],
  ["/icon-192.png", [Bun.file(icon192), "image/png"]],
  ["/icon-512.png", [Bun.file(icon512), "image/png"]],
]);
