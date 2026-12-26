// @ts-check
// Shared helpers for the shot engine (shots.js): escaping, DOM, text
// measuring and fitting, syntax tint, icons and tones. Stateless: every
// build draws with the same kit. Loaded by stage.html before stage.js.
(function (kit) {
  // The canvas unit (16 × 9 of them fill the 1920 × 1080 frame) and the ink.
  var U = 120;
  var INK = "#16101e";
  // Martian Mono's advance, in ems, at the cut the stage pins (engine.css).
  var MONO = 0.65;

  // Model-written ids and names index tables, and "constructor" is a fine id:
  // no lookup may reach a prototype.
  function dict() {
    return Object.create(null);
  }
  function own(table, key) {
    return Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined;
  }

  // ---------- DOM + text ----------
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c];
    });
  }
  function h(tag, cls, style, parent, html) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (style) e.style.cssText = style;
    if (html != null) e.innerHTML = html;
    if (parent) parent.appendChild(e);
    return e;
  }
  var ctx2d = document.createElement("canvas").getContext("2d");
  function textW(text, font) {
    ctx2d.font = font;
    return ctx2d.measureText(text).width;
  }
  function wrap(text, font, maxW) {
    var out = [];
    var line = "";
    String(text)
      .split(/\s+/)
      .forEach(function (w) {
        var next = line ? line + " " + w : w;
        if (line && textW(next, font) > maxW) {
          out.push(line);
          line = w;
        } else line = next;
      });
    if (line) out.push(line);
    return out;
  }
  // Largest size at which the text wraps inside the box.
  function fitSize(text, fontOf, maxW, maxH, lineHeight, max, min) {
    var longest = String(text)
      .split(/\s+/)
      .sort(function (a, b) {
        return b.length - a.length;
      })[0] || "";
    for (var s = max; s > min; s -= 1) {
      var font = fontOf(s);
      if (textW(longest, font) > maxW) continue;
      if (wrap(text, font, maxW).length * s * lineHeight <= maxH) return s;
    }
    return min;
  }
  // The canvas estimates above miss italics, kerning and flex padding, so every
  // text block is checked against its real layout: shrink until the content
  // fits its width (and height, when given), then ellipsize what still spills.
  function fitText(node, maxH, min) {
    var size = parseFloat(getComputedStyle(node).fontSize);
    function fits() {
      return node.scrollWidth <= node.clientWidth + 1 && (maxH == null || node.scrollHeight <= maxH + 1);
    }
    var start = size;
    while (!fits() && size > min) {
      size -= 1;
      node.style.fontSize = size + "px";
    }
    // Widths are whole pixels here and fractional on screen: text shrunk
    // to just fit keeps a pixel of slack, or it can still paint an ellipsis.
    if (size < start && size > min) {
      size -= 1;
      node.style.fontSize = size + "px";
    }
    if (!fits()) {
      node.style.overflow = "hidden";
      node.style.textOverflow = "ellipsis";
    }
    return size;
  }
  function monoFit(lines, maxW, maxH, max, min, lineHeight) {
    var longest = Math.max.apply(null, lines.map(function (l) { return l.length; }).concat([8]));
    var byW = maxW / (longest * MONO);
    var byH = maxH / (Math.max(1, lines.length) * lineHeight);
    return Math.max(min, Math.min(max, Math.floor(Math.min(byW, byH))));
  }
  function accentHtml(text) {
    return esc(text).replace(/\*([^*]+)\*/g, '<span class="it">$1</span>');
  }
  // Split display text into words, carrying *accent* spans that cross word boundaries.
  function accentWords(text) {
    var on = false;
    return String(text)
      .split(/\s+/)
      .filter(Boolean)
      .map(function (word) {
        var starts = word.charAt(0) === "*";
        var clean = word.replace(/\*/g, "");
        if (starts) on = true;
        var html = on ? '<span class="it">' + esc(clean) + "</span>" : esc(clean);
        if (word.length > 1 && word.charAt(word.length - 1) === "*") on = false;
        else if (!starts && word.indexOf("*") > 0) on = !on;
        return html;
      });
  }

  // ---------- syntax tint ----------
  var KW = dict();
  "const let var function return if else for while do switch case break continue new class extends implements import export from default async await yield try catch finally throw typeof instanceof in of this super null undefined true false def lambda pass raise with as elif not and or is None True False self func package type struct interface map chan go defer select range fn pub impl trait enum mod use match mut ref where crate static public private protected void int string bool readonly abstract override val fun object when"
    .split(" ")
    .forEach(function (k) {
      KW[k] = 1;
    });
  function tint(line, hashComments) {
    var re = hashComments
      ? /(#.*$)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|(\b\d+(?:\.\d+)?\b)|([A-Za-z_$][\w$]*)/g
      : /(\/\/.*$|\/\*.*?\*\/)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)|(\b\d+(?:\.\d+)?\b)|([A-Za-z_$][\w$]*)/g;
    var out = "";
    var last = 0;
    var m;
    while ((m = re.exec(line))) {
      out += esc(line.slice(last, m.index));
      if (m[1]) out += '<span class="tk-c">' + esc(m[1]) + "</span>";
      else if (m[2]) out += '<span class="tk-s">' + esc(m[2]) + "</span>";
      else if (m[3]) out += '<span class="tk-n">' + esc(m[3]) + "</span>";
      else out += KW[m[4]] ? '<span class="tk-k">' + esc(m[4]) + "</span>" : esc(m[4]);
      last = m.index + m[0].length;
    }
    return out + esc(line.slice(last));
  }

  // ---------- icons (24×24 line art, in the colour of the part they sit on) ----------
  var ICON = {
    server: '<rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.5h.01M7 16.5h.01"/>',
    database: '<ellipse cx="12" cy="5.5" rx="8" ry="3"/><path d="M4 5.5v13c0 1.7 3.6 3 8 3s8-1.3 8-3v-13M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"/>',
    user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4.4 3.6-7 8-7s8 2.6 8 7"/>',
    file: '<path d="M14 3H6v18h12V7z"/><path d="M14 3v4h4"/>',
    folder: '<path d="M3 6.5A1.5 1.5 0 0 1 4.5 5H10l2 2.5h7.5A1.5 1.5 0 0 1 21 9v9.5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5z"/>',
    globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.5 3.5 5.5 3.5 9s-1 6.5-3.5 9c-2.5-2.5-3.5-5.5-3.5-9s1-6.5 3.5-9z"/>',
    lock: '<rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',
    bolt: '<path d="M13 2 4 14h7l-1 8 9-12h-7z"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    queue: '<rect x="3" y="4" width="18" height="4" rx="1"/><rect x="3" y="10" width="18" height="4" rx="1"/><rect x="3" y="16" width="18" height="4" rx="1"/>',
    cpu: '<rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4"/>',
    cloud: '<path d="M7 18a4.5 4.5 0 0 1-.5-9 6 6 0 0 1 11.5 1.5A4 4 0 0 1 17.5 18z"/>',
    key: '<circle cx="8" cy="15" r="4"/><path d="M11 12l9-9M16 7l3 3"/>',
    gear: '<circle cx="12" cy="12" r="3.5"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9 7 7M17 17l2.1 2.1M4.9 19.1 7 17M17 7l2.1-2.1"/>',
    package: '<path d="M3 7.5 12 3l9 4.5v9L12 21l-9-4.5z"/><path d="M3 7.5 12 12l9-4.5M12 12v9"/>',
    browser: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M6.5 6.5h.01M9 6.5h.01"/>',
    terminal: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 9l3 3-3 3M12 15h5"/>',
    shield: '<path d="M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6z"/>',
    cache: '<path d="M4 7c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3zM4 7v10c0 1.7 3.6 3 8 3M20 7v4"/><path d="M15 16l2 2 4-4"/>',
  };
  function icon(name, size) {
    if (!own(ICON, name)) return "";
    return (
      '<svg width="' + size + '" height="' + size + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0">' +
      ICON[name] +
      "</svg>"
    );
  }
  var CHECK = '<svg width="24" height="24" viewBox="0 0 22 22" fill="none" stroke="#0f7a48" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"><path d="M4 11 L9 16 L18 6"/></svg>';
  var CROSS = '<svg width="24" height="24" viewBox="0 0 22 22" fill="none" stroke="#b4232f" stroke-width="3.4" stroke-linecap="round"><path d="M5 5 L17 17 M17 5 L5 17"/></svg>';
  // The GitDiagram mark, drawn exactly as the site draws it
  // (src/components/e6/brand-mark-drawing.ts, src/app/icon.svg; a test keeps
  // them equal): a purple block with its front corner cut away, lit inside,
  // its corners rounded and ringed in ink. Each copy clips to its own outline.
  var MARK_OUTLINE =
    "M29.23 5.6Q32 4 34.77 5.6L53.48 16.4Q56.25 18 56.25 21.2L56.25 42.8Q56.25 46 53.48 47.6L34.77 58.4Q32 60 29.23 58.4L10.52 47.6Q7.75 46 7.75 42.8L7.75 21.2Q7.75 18 10.52 16.4Z";
  var MARK_FACES = [
    ["32,4 56.25,18 32,32 7.75,18", "#c99bff"],
    ["7.75,18 32,32 32,60 7.75,46", "#8d44ec"],
    ["32,32 56.25,18 56.25,46 32,60", "#5116a8"],
    ["19.39,24.72 32,17.44 32,32 19.39,39.28", "#d9bffc"],
    ["44.61,24.72 32,17.44 32,32 44.61,39.28", "#f6eeff"],
    ["32,46.56 19.39,39.28 32,32 44.61,39.28", "#ffffff"],
  ];
  var MARK_SHINE = [
    ["M7.75 18L32 4L56.25 18", 1.1, 0.85],
    ["M44.61 24.72L32 17.44L19.39 24.72", 1.3, 0.6],
  ];
  var MARK_RIM = { width: 2.6, color: "#2a0d57" };
  var marks = 0;
  function glyph(size) {
    var s = size == null ? "100%" : String(size);
    var clip = "gd-mark-" + ++marks;
    var body = "";
    MARK_FACES.forEach(function (face) {
      body += '<polygon points="' + face[0] + '" fill="' + face[1] + '" stroke="' + face[1] + '" stroke-width="1.6"/>';
    });
    MARK_SHINE.forEach(function (line) {
      body += '<path d="' + line[0] + '" fill="none" stroke="#fff" stroke-opacity="' + line[2] + '" stroke-width="' + line[1] + '" stroke-linecap="round"/>';
    });
    return (
      '<svg class="glyph" width="' + s + '" height="' + s + '" viewBox="2 2 60 60" overflow="visible" aria-hidden="true">' +
      '<defs><clipPath id="' + clip + '"><path d="' + MARK_OUTLINE + '"/></clipPath></defs>' +
      '<g clip-path="url(#' + clip + ')" stroke-linejoin="round">' + body + "</g>" +
      '<path d="' + MARK_OUTLINE + '" fill="none" stroke="' + MARK_RIM.color + '" stroke-width="' + MARK_RIM.width + '" stroke-linejoin="round"/>' +
      "</svg>"
    );
  }
  kit.MARK = { outline: MARK_OUTLINE, faces: MARK_FACES, shine: MARK_SHINE, rim: MARK_RIM };
  // A part's tone is a class (engine.css: .t-plain … .t-ghost); these are
  // its words' and its icon's colours, and the colour a highlight lights it to.
  var TONE_BG = { plain: "#f3edfb", accent: "#c084fc", soft: "#e4cffe", ok: "#e2f4e9", bad: "#fbe4e7", ghost: "#ebe0fa" };
  var TONE_INK = { plain: INK, accent: "#12081d", soft: INK, ok: "#0f7a48", bad: "#b4232f", ghost: "#7b6f8a" };
  var TONE_ICON = { plain: "#7e22ce", accent: "#12081d", soft: "#7e22ce", ok: "#0f7a48", bad: "#b4232f", ghost: "#a597b6" };
  var TONE_LIT = { plain: "#e6d1ff", accent: "#d9b6fe", soft: "#d8b8fe", ok: "#c9ecd8", bad: "#f7cdd3", ghost: "#e2d2fa" };
  var PAINT = { none: "none", paper: "#f3e9fe", card: "#fdfbff", accent: "#c084fc", soft: "#e9d5ff", ink: INK, ok: "#d7f0e1", bad: "#fbdde1" };
  function toneOf(name) {
    return own(TONE_BG, name) ? name : "plain";
  }

  // ---------- clock ----------
  // The server's normalizeWord (src/server/explainer/text.ts).
  function norm(w) {
    return String(w || "").toLowerCase().replace(/[^a-z0-9.#/]/g, "").replace(/^\.{2,}|\.+$/g, "");
  }
  // Numbers as the film shows them: 1,234 and 1.25.
  function fmt(v) {
    return Number.isInteger(v) ? v.toLocaleString("en-US") : v.toLocaleString("en-US", { maximumFractionDigits: 2 });
  }

  kit.U = U;
  kit.INK = INK;
  kit.MONO = MONO;
  kit.glyph = glyph;
  kit.TONE_ICON = TONE_ICON;
  kit.TONE_LIT = TONE_LIT;
  kit.dict = dict;
  kit.own = own;
  kit.esc = esc;
  kit.h = h;
  kit.textW = textW;
  kit.fitSize = fitSize;
  kit.fitText = fitText;
  kit.monoFit = monoFit;
  kit.accentHtml = accentHtml;
  kit.accentWords = accentWords;
  kit.tint = tint;
  kit.icon = icon;
  kit.CHECK = CHECK;
  kit.CROSS = CROSS;
  kit.TONE_BG = TONE_BG;
  kit.TONE_INK = TONE_INK;
  kit.PAINT = PAINT;
  kit.toneOf = toneOf;
  kit.norm = norm;
  kit.fmt = fmt;
})((/** @type {any} */ (window).ShotKit = /** @type {any} */ (window).ShotKit || {}));
