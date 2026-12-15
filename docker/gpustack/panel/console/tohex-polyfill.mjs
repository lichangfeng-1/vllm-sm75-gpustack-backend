import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// DSH's bundled pdf.js calls Uint8Array.prototype.toHex (document fingerprints)
// and toBase64 / Uint8Array.fromBase64 (font data URLs, signature decompression)
// without shipping a polyfill in the pdf bundle. Older runtimes lack these TC39
// proposal-arraybuffer-base64 methods, so every PDF preview throws "n.toHex is
// not a function". Inject a spec-faithful polyfill into the frontend document
// head before any module runs. Native implementations are never overridden.
export const POLYFILL_MARKER = "/* sm75-tohex-polyfill */";

export function polyfillScript() {
  return `<script>${POLYFILL_MARKER}
(function () {
  "use strict";
  if (typeof Uint8Array === "undefined") return;
  var define = function (target, name, value) {
    if (target[name]) return;
    Object.defineProperty(target, name, { value: value, writable: true, configurable: true });
  };
  var HEX = "0123456789abcdef";
  function hexVal(c) {
    if (c >= 48 && c <= 57) return c - 48;
    if (c >= 97 && c <= 102) return c - 87;
    if (c >= 65 && c <= 70) return c - 55;
    return -1;
  }
  define(Uint8Array.prototype, "toHex", function () {
    var out = "";
    for (var i = 0; i < this.length; i++) {
      var b = this[i];
      out += HEX[b >> 4] + HEX[b & 15];
    }
    return out;
  });
  define(Uint8Array, "fromHex", function (hex) {
    if (typeof hex !== "string") throw new TypeError("Uint8Array.fromHex requires a string");
    if (hex.length % 2 !== 0) throw new SyntaxError("Uint8Array.fromHex: odd-length hex string");
    var out = new Uint8Array(hex.length / 2);
    for (var i = 0; i < out.length; i++) {
      var hi = hexVal(hex.charCodeAt(i * 2)), lo = hexVal(hex.charCodeAt(i * 2 + 1));
      if (hi < 0 || lo < 0) throw new SyntaxError("Uint8Array.fromHex: invalid hex character");
      out[i] = (hi << 4) | lo;
    }
    return out;
  });
  var B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  define(Uint8Array.prototype, "toBase64", function (options) {
    var alphabet = options && options.alphabet === "base64url"
      ? "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_" : B64;
    var omitPadding = !!(options && options.omitPadding);
    var out = "", i;
    for (i = 0; i + 2 < this.length; i += 3) {
      var n = (this[i] << 16) | (this[i + 1] << 8) | this[i + 2];
      out += alphabet[(n >> 18) & 63] + alphabet[(n >> 12) & 63] + alphabet[(n >> 6) & 63] + alphabet[n & 63];
    }
    var rem = this.length - i;
    if (rem === 1) {
      var n1 = this[i] << 16;
      out += alphabet[(n1 >> 18) & 63] + alphabet[(n1 >> 12) & 63] + (omitPadding ? "" : "==");
    } else if (rem === 2) {
      var n2 = (this[i] << 16) | (this[i + 1] << 8);
      out += alphabet[(n2 >> 18) & 63] + alphabet[(n2 >> 12) & 63] + alphabet[(n2 >> 6) & 63] + (omitPadding ? "" : "=");
    }
    return out;
  });
  define(Uint8Array, "fromBase64", function (str, options) {
    if (typeof str !== "string") throw new TypeError("Uint8Array.fromBase64 requires a string");
    var url = options && options.alphabet === "base64url";
    var s = url ? str.replace(/-/g, "+").replace(/_/g, "/") : str;
    s = s.replace(/=+$/, "");
    if (/[^A-Za-z0-9+/]/.test(s)) throw new SyntaxError("Uint8Array.fromBase64: invalid base64 character");
    var out = new Uint8Array(Math.floor(s.length * 3 / 4));
    var buffer = 0, bits = 0, idx = 0;
    for (var i = 0; i < s.length; i++) {
      buffer = (buffer << 6) | B64.indexOf(s[i]);
      bits += 6;
      if (bits >= 8) {
        bits -= 8;
        out[idx++] = (buffer >> bits) & 255;
      }
    }
    return out;
  });
})();
</script>`;
}

export function applyToHexPolyfill(base = "/opt/harness/node_modules") {
  const index = path.join(base, "@deepseek-ai/dsh-web-frontend", "dist", "index.html");
  let html = fs.readFileSync(index, "utf8");
  if (html.includes(POLYFILL_MARKER)) return { injected: false };
  const head = html.match(/<head[^>]*>/i);
  if (!head) throw Error("Harness frontend index.html head anchor changed");
  // Prepend into <head> so the polyfill runs before any module script or stylesheet.
  html = html.replace(head[0], head[0] + "\n    " + polyfillScript());
  fs.writeFileSync(index, html);
  return { injected: true };
}

if (process.argv[1] && fs.existsSync(process.argv[1]) && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url))
  console.log(JSON.stringify(applyToHexPolyfill(process.argv[2])));