// Shot engine: draws a free-form shot plan (window.SPEC, version 2) on the
// narration clock (window.TIMING). Every element and action lands on the word
// that cued it. Model-written text only ever reaches the DOM escaped.
function build() {
  var S = window.SPEC;
  var M = window.META;
  var T = window.TIMING;
  var DUR = T.DURATION;
  var TB = T.beats;
  var NS = "http://www.w3.org/2000/svg";
  // The colour channels are engraved in: the site's groove ink at its
  // strength, mixed onto the slab ahead of time, so channels that share a
  // trunk never darken each other where they overlap.
  var GROOVE = "#8f78ad";
  var tl = gsap.timeline({ paused: true });
  var stage = document.getElementById("scenes");
  // Helpers and geometry (kit.js, camera.js) and the sound mixer (sound.js).
  var K = window.ShotKit;
  var U = K.U;
  var INK = K.INK;
  var dict = K.dict;
  var own = K.own;
  var esc = K.esc;
  var h = K.h;
  var textW = K.textW;
  var fitSize = K.fitSize;
  var fitText = K.fitText;
  var monoFit = K.monoFit;
  var accentHtml = K.accentHtml;
  var accentWords = K.accentWords;
  var tint = K.tint;
  var icon = K.icon;
  var CHECK = K.CHECK;
  var CROSS = K.CROSS;
  var TONE_INK = K.TONE_INK;
  var TONE_ICON = K.TONE_ICON;
  var TONE_LIT = K.TONE_LIT;
  var MONO = K.MONO;
  var PAINT = K.PAINT;
  var toneOf = K.toneOf;
  var norm = K.norm;
  var fmt = K.fmt;
  var rectOf = K.rectOf;
  var route = K.route;
  var pathOf = K.pathOf;
  var lerpRect = K.lerpRect;
  var square = K.square;
  var focusView = K.focusView;
  var autoView = K.autoView;
  // The frame: the wide 1920 × 1080 one, or a tall one for reels (stage.js).
  var F = K.frame;
  var sound = K.sound();
  var sfx = sound.sfx;

  // ---------- clock ----------
  // An exact word first, so a cue for "data" never lands on an earlier
  // "database"; a shared stem ("route" for "routes") only as a fallback.
  function cueTime(bi, word) {
    var c = norm(word);
    if (!c) return null;
    var ws = TB[bi].words;
    var k;
    for (k = 0; k < ws.length; k++) if (ws[k].w === c) return ws[k].s;
    for (k = 0; k < ws.length; k++) {
      var w = ws[k].w;
      if ((c.length > 3 && w.indexOf(c) === 0) || (w.length > 3 && c.indexOf(w) === 0)) return ws[k].s;
    }
    return null;
  }

  // ---------- scenes ----------
  var beats = S.beats;
  var scenes = [];
  beats.forEach(function (b, i) {
    var last = scenes[scenes.length - 1];
    if (last && last.id === b.scene) last.beats.push(i);
    else scenes.push({ id: b.scene, beats: [i], transition: b.transition });
  });
  var CYCLE = ["slide", "push", "zoom", "slide", "cut", "push", "zoom"];
  // Overlap at a scene change, delay before framing a late arrival, and
  // the time a new subject needs to be seen before the scene leaves.
  var CROSSFADE = 0.18;
  var LATE_FRAME = 1.5;
  var MIN_SHOWN = 1.1;
  var endAt = Math.min(DUR - 2.4, T.SPEECH_END + 0.5);
  // A feed cut (the vertical MP4, stage.js) opens on its first beat already
  // built, and its end card comes in under the last spoken line instead of
  // after it, so the film can stop right after the last word.
  var FEED = Boolean(K.feed);
  if (FEED && TB.length) endAt = Math.max(0.5, Math.min(endAt, Math.max(TB[TB.length - 1].start + 1.2, T.SPEECH_END - 1)));
  scenes.forEach(function (sc, k) {
    var first = sc.beats[0];
    sc.tIn = k === 0 ? 0 : TB[first].start - 0.22;
    sc.tOut = k === scenes.length - 1 ? endAt : TB[scenes[k + 1].beats[0]].start - 0.22;
    sc.transition = sc.transition || CYCLE[k % CYCLE.length];
  });

  function transitionIn(el, kind, t) {
    if (kind === "slide") tl.fromTo(el, { x: 80, opacity: 0 }, { x: 0, opacity: 1, duration: 0.42, ease: "power3.out" }, t);
    else if (kind === "push") tl.fromTo(el, { y: 64, opacity: 0 }, { y: 0, opacity: 1, duration: 0.42, ease: "power3.out" }, t);
    else if (kind === "zoom") tl.fromTo(el, { scale: 0.96, opacity: 0 }, { scale: 1, opacity: 1, duration: 0.45, ease: "power3.out" }, t);
    else tl.fromTo(el, { opacity: 0 }, { opacity: 1, duration: 0.06 }, t);
  }
  function transitionOut(el, kind, t) {
    if (kind === "slide") tl.to(el, { x: -80, opacity: 0, duration: 0.3, ease: "power2.in" }, t - 0.3);
    else if (kind === "push") tl.to(el, { y: -64, opacity: 0, duration: 0.3, ease: "power2.in" }, t - 0.3);
    else if (kind === "zoom") tl.to(el, { scale: 1.05, opacity: 0, duration: 0.32, ease: "power2.in" }, t - 0.32);
    else tl.to(el, { opacity: 0, duration: 0.05 }, t - 0.05);
  }

  // ---------- element builders ----------
  // Each returns { el, enter(t) } plus whatever later actions need (a label to
  // replace, line bars, typed lines). A visual made of sibling nodes (an
  // arrow) lists them all in `nodes`, so every action reaches every part.
  function place(parent, e, extra) {
    var el = h(
      "div",
      "shot",
      "position:absolute;left:" + e.x * U + "px;top:" + e.y * U + "px;width:" + e.w * U + "px;height:" + e.h * U + "px;" + (extra || ""),
      parent,
    );
    el.dataset.id = e.id;
    el.dataset.kind = e.kind;
    return el;
  }
  // A raised part in a tone (engine.css .tile): its colour, its light and
  // its edge come from the class; a highlight lights its colour.
  function card(parent, e, tone, extra, shape) {
    var el = place(parent, e, "overflow:hidden;" + (extra || ""));
    el.className += " tile " + (shape ? shape + " " : "") + "t-" + tone;
    el.dataset.tone = tone;
    return el;
  }
  // An LED for a tone: lit in its colour, or off.
  var LED = { plain: "", soft: " on", accent: " ink", ok: " ok", bad: " bad", ghost: "" };
  function led(tone, size, style) {
    return '<i class="led' + (own(LED, tone) || "") + '" style="width:' + size + "px;height:" + size + "px;" + (style || "") + '"></i>';
  }
  // A panel's head: a lit LED and its title, engraved off the body.
  function panelHead(el, height, size, title) {
    return h("div", "panel-head", "height:" + height + "px;font-size:" + size + "px", el, led("soft", 11) + '<span style="overflow:hidden;text-overflow:ellipsis">' + esc(title) + "</span>");
  }
  function popIn(el, t, o) {
    o = o || {};
    tl.fromTo(el, { opacity: 0, scale: o.from || 0.9 }, { opacity: 1, scale: 1, duration: o.d || 0.36, ease: o.ease || "back.out(1.15)" }, t);
  }
  function riseIn(el, t, o) {
    o = o || {};
    tl.fromTo(el, { opacity: 0, y: o.y == null ? 30 : o.y, x: o.x || 0 }, { opacity: 1, y: 0, x: 0, duration: o.d || 0.42, ease: "power3.out" }, t);
  }
  function typeIn(el, t, d) {
    var n = Math.max(1, (el.textContent || "").length);
    tl.fromTo(el, { clipPath: "inset(0 100% 0 0)" }, { clipPath: "inset(0 0% 0 0)", duration: d, ease: "steps(" + n + ")" }, t);
    tl.set(el, { clipPath: "none" }, t + d + 0.01);
  }
  var MONO_FONT = "'Martian Mono'";
  var DISPLAY = function (s) { return "640 " + s + 'px "Archivo Display"'; };

  // Match the server's subject check, including older plans that still
  // contain empty text after their repository checks.
  function isSubject(e) {
    function text(value) { return typeof value === "string" && value.trim().length > 0; }
    function lines(values) { return Array.isArray(values) && values.some(text); }
    switch (e.kind) {
      case "arrow": case "browser": return false;
      case "heading": case "text": case "chip": case "stamp": return text(e.text);
      case "box": return text(e.label) || text(e.sub);
      case "terminal": case "code": return lines(e.lines);
      case "request": return text(e.url) || lines(e.lines);
      case "list": return lines(e.items);
      case "bars": return (e.items || []).some(function (bar) { return text(bar.label); });
      case "table": return lines(e.columns) || (e.rows || []).some(lines);
      default: return Boolean(B[e.kind]);
    }
  }
  var B = dict();
  B.heading = function (e, layer) {
    var W = e.w * U;
    var H = e.h * U;
    var size = fitSize(e.text.replace(/\*/g, ""), DISPLAY, W, H, 1.04, 140, 28);
    var el = place(layer, e, "display:flex;align-items:center;");
    var inner = h("div", "disp", "width:100%;font-size:" + size + "px;line-height:1.04", el);
    var spans = [];
    accentWords(e.text).forEach(function (w) {
      var sp = h("span", "hw", "", inner, w);
      inner.appendChild(document.createTextNode(" "));
      spans.push(sp);
    });
    fitText(inner, H, 24);
    return {
      el: el,
      label: inner,
      labelHost: el,
      enter: function (t) {
        spans.forEach(function (sp, k) {
          tl.fromTo(sp, { opacity: 0, y: 34 }, { opacity: 1, y: 0, duration: 0.42, ease: "power3.out" }, t + k * 0.045);
        });
      },
    };
  };
  B.text = function (e, layer) {
    var W = e.w * U;
    var H = e.h * U;
    var fam = e.mono ? MONO_FONT : "Archivo";
    var weight = e.mono ? 450 : 500;
    var max = { s: 26, m: 36, l: 50 }[e.size] || 36;
    var size = fitSize(e.text, function (s) { return weight + " " + s + "px " + fam; }, W, H, 1.3, max, 16);
    var color = e.tone === "muted" ? "var(--ink-2)" : e.tone === "accent" ? "var(--accent)" : INK;
    var el = place(layer, e, "display:flex;align-items:center;");
    var inner = h("div", "", "width:100%;font:" + weight + " " + size + "px/1.3 " + fam + ";letter-spacing:" + (e.mono ? "-0.01em" : "-0.005em") + ";color:" + color, el, esc(e.text));
    fitText(inner, H, 14);
    return { el: el, label: inner, labelHost: el, enter: function (t) { riseIn(el, t, { y: 18, d: 0.36 }); } };
  };
  B.code = function (e, layer, future) {
    var el = card(layer, e, "plain");
    panelHead(el, 52, 17, e.title || "");
    var extra = future.filter(function (a) { return a.do === "type"; }).map(function (a) { return a.line || ""; });
    var all = e.lines.concat(extra);
    var lh = 1.62;
    var fs = monoFit(all, e.w * U - 100, e.h * U - 52 - 26, 32, 16, lh);
    var maxChars = Math.floor((e.w * U - 100) / (fs * MONO));
    all = all.map(function (l) { return l.length > maxChars ? l.slice(0, maxChars - 1) + "…" : l; });
    e = Object.assign({}, e, { lines: all.slice(0, e.lines.length) });
    extra = all.slice(e.lines.length);
    var hash = /\.(py|rb|sh|ex|exs|r|jl|pl|toml|ya?ml)$/i.test(e.title || "");
    var body = h("div", "", "position:absolute;left:0;right:0;top:52px;bottom:0;padding:13px 0", el);
    var bars = {};
    var lineEls = [];
    function line(text, i) {
      var y = 13 + i * fs * lh;
      var num = h("div", "mono", "position:absolute;left:14px;top:" + y + "px;width:42px;text-align:right;font:400 " + (fs - 4) + "px/" + fs * lh + "px " + MONO_FONT + ";color:var(--faint)", body, String(i + 1));
      var code = h("div", "code", "position:absolute;left:72px;top:" + y + "px;font-size:" + fs + "px;line-height:" + fs * lh + "px;white-space:pre;width:max-content", body, text.trim() === "…" ? '<span class="tk-c">…</span>' : tint(text, hash));
      code.lineNumber = num;
      return code;
    }
    function bar(n) {
      if (n < 1 || n > all.length) return null;
      if (!bars[n]) bars[n] = h("div", "hl", "left:8px;right:8px;top:" + (13 + (n - 1) * fs * lh) + "px;height:" + fs * lh + "px;width:auto", body);
      if (body.firstChild !== bars[n]) body.insertBefore(bars[n], body.firstChild);
      return bars[n];
    }
    e.lines.forEach(function (l, i) { lineEls.push(line(l, i)); });
    // A line still to be typed has no number yet: a column of numbers beside
    // nothing reads as a broken panel.
    var pending = extra.map(function (l, i) {
      var n = line(l, e.lines.length + i);
      n.style.opacity = 0;
      n.lineNumber.style.opacity = 0;
      return n;
    });
    return {
      el: el,
      bar: bar,
      pending: pending,
      enter: function (t) {
        riseIn(el, t, { y: 26 });
        lineEls.forEach(function (n, i) {
          tl.fromTo(n.lineNumber, { opacity: 0 }, { opacity: 1, duration: 0.12 }, t + 0.18 + i * 0.05);
          typeIn(n, t + 0.18 + i * 0.05, Math.min(0.26, 0.04 + (n.textContent || "").length * 0.006));
        });
        (e.focus || []).forEach(function (n) { var b = bar(n); if (b) tl.fromTo(b, { scaleX: 0 }, { scaleX: 1, duration: 0.3, ease: "power3.out" }, t + 0.5); });
        sfx("pop", t + 0.05, -17, 0.8);
      },
    };
  };
  // A terminal is a dark key; lit, its rim glows purple. Both shadows list
  // the same layers, so a highlight can tween between them.
  var TERM_REST = "inset 0 2px 0 rgba(255,255,255,0.09), 0 0 0 1.5px #07040b, 0 6px 0 0 #0e0b13, 0 6px 0 1.5px #07040b, 0 10px 6px rgba(52,22,94,0.2), 0 28px 44px -14px rgba(52,22,94,0.4)";
  var TERM_LIT = "inset 0 2px 0 rgba(255,255,255,0.12), 0 0 0 2.5px #c084fc, 0 6px 0 0 #5b2a99, 0 6px 0 2.5px #c084fc, 0 10px 6px rgba(52,22,94,0.2), 0 0 0 12px rgba(192,132,252,0.3)";
  B.terminal = function (e, layer, future) {
    var el = place(layer, e, "background-color:#1d1926;background-image:linear-gradient(180deg,#2b2636,rgba(43,38,54,0) 70%);border-radius:22px;box-shadow:" + TERM_REST + ";overflow:hidden;");
    var head = h("div", "", "height:46px;display:flex;align-items:center;gap:9px;padding:0 18px;box-shadow:0 1.5px 0 rgba(0,0,0,0.5),0 3px 0 rgba(255,255,255,0.05);font:450 15px/1 " + MONO_FONT + ";color:#958ca3;white-space:nowrap;overflow:hidden", el);
    head.innerHTML = '<i class="led on" style="width:10px;height:10px"></i><i class="led dark" style="width:10px;height:10px"></i><i class="led dark" style="width:10px;height:10px"></i><span style="margin-left:8px;overflow:hidden;text-overflow:ellipsis">' + esc(e.title || "terminal") + "</span>";
    var extra = future.filter(function (a) { return a.do === "type"; }).map(function (a) { return a.line || ""; });
    var all = e.lines.concat(extra);
    var fs = monoFit(all, e.w * U - 50, e.h * U - 46 - 24, 30, 16, 1.55);
    var cut = Math.floor((e.w * U - 50) / (fs * MONO));
    all = all.map(function (l) { return l.length > cut ? l.slice(0, cut - 1) + "…" : l; });
    e = Object.assign({}, e, { lines: all.slice(0, e.lines.length) });
    extra = all.slice(e.lines.length);
    var body = h("div", "", "position:absolute;left:24px;right:16px;top:60px", el);
    function line(text) {
      var cmd = /^\$ /.test(text);
      return h("div", "", "font:450 " + fs + "px/" + fs * 1.55 + "px " + MONO_FONT + ";letter-spacing:-0.01em;white-space:pre;width:max-content;color:" + (cmd ? "#f1ecf8" : "#ada3bc"), body, cmd ? '<span style="color:#c084fc">$</span> ' + esc(text.slice(2)) : esc(text));
    }
    var lines = e.lines.map(line);
    var pending = extra.map(function (l) { var n = line(l); n.style.opacity = 0; return n; });
    return {
      el: el,
      dark: true,
      pending: pending,
      enter: function (t) {
        riseIn(el, t, { y: 26 });
        var at = t + 0.2;
        lines.forEach(function (n) {
          if (/^\$ /.test(n.textContent || "") || n.textContent.charAt(0) === "$") {
            typeIn(n, at, Math.min(0.7, 0.05 + n.textContent.length * 0.018));
            at += Math.min(0.75, 0.1 + n.textContent.length * 0.018);
          } else {
            tl.fromTo(n, { opacity: 0 }, { opacity: 1, duration: 0.08 }, at);
            at += 0.06;
          }
        });
        sfx("pop", t + 0.05, -17, 0.8);
      },
    };
  };
  B.box = function (e, layer) {
    var W = e.w * U;
    var H = e.h * U;
    var tn = toneOf(e.tone);
    var el = card(layer, e, tn, "display:flex;align-items:center;gap:16px;padding:0 22px;");
    var ic = e.icon && e.icon !== "none" ? Math.min(44, H * 0.4) : 0;
    if (ic) h("span", "", "display:flex;flex-shrink:0;color:" + TONE_ICON[tn], el, icon(e.icon, ic));
    var col = h("div", "", "position:relative;flex:1;min-width:0;height:100%;display:flex;flex-direction:column;justify-content:center", el);
    var tw = W - 48 - (ic ? ic + 16 : 0);
    var ls = fitSize(e.label, function (s) { return "620 " + s + "px Archivo"; }, tw, (e.sub ? H * 0.5 : H * 0.72), 1.12, 46, 16);
    var label = h("div", "", "font:620 " + ls + "px/1.12 Archivo;color:" + TONE_INK[tn] + ";letter-spacing:-0.015em", col, esc(e.label));
    var sub = null;
    if (e.sub) {
      var ss = Math.max(14, Math.min(24, Math.floor(tw / (e.sub.length * MONO)), Math.floor(H * 0.22)));
      var subInk = tn === "accent" ? "rgba(18,8,29,0.76)" : tn === "ok" || tn === "bad" ? TONE_INK[tn] : "var(--muted)";
      sub = h("div", "mono", "margin-top:7px;font:450 " + ss + "px/1.2 " + MONO_FONT + ";letter-spacing:-0.01em;color:" + subInk + ";opacity:" + (tn === "ok" || tn === "bad" ? 0.75 : 1) + ";white-space:nowrap;overflow:hidden;text-overflow:ellipsis", col, esc(e.sub));
    }
    fitText(label, H - (sub ? sub.offsetHeight + 7 : 0) - 8, 13);
    return { el: el, label: label, labelHost: col, enter: function (t) { popIn(el, t); sfx("pop", t, -15); } };
  };
  B.chip = function (e, layer) {
    var H = e.h * U;
    var tn = toneOf(e.tone);
    var dot = Math.max(9, Math.min(13, Math.round(H * 0.18)));
    var fs = Math.max(15, Math.min(Math.floor(H * 0.42), Math.floor((e.w * U - 40 - dot - 10) / (e.text.length * MONO))));
    var el = card(layer, e, tn, "display:flex;align-items:center;justify-content:center;padding:0 20px;font:550 " + fs + "px/1 " + MONO_FONT + ";letter-spacing:-0.01em;color:" + TONE_INK[tn] + ";white-space:nowrap", "pill");
    // The LED travels with the words, so a replaced label stays centred.
    var face = function (text) { return led(tn, dot) + '<span style="flex-shrink:0">' + esc(text) + "</span>"; };
    // Room above and below the words: clipped to a 1em line, descenders were cut.
    var label = h("span", "", "display:flex;align-items:center;justify-content:center;gap:10px;min-width:0;max-width:100%;overflow:hidden;line-height:1.35", el, face(e.text));
    fitText(label, null, 12);
    return { el: el, label: label, labelHost: el, face: face, enter: function (t) { popIn(el, t); } };
  };
  B.file = function (e, layer) {
    var H = e.h * U;
    var parts = String(e.path).split("/");
    var name = parts.pop();
    var dir = parts.join("/");
    var el = card(layer, e, "plain", "display:flex;align-items:center;gap:16px;padding:0 20px;");
    h("span", "", "display:flex;flex-shrink:0;color:var(--accent)", el, icon("file", Math.min(38, H * 0.46)));
    var col = h("div", "", "flex:1;min-width:0", el);
    var ns = Math.max(16, Math.min(Math.floor(H * 0.32), Math.floor((e.w * U - 96) / (name.length * MONO)), 28));
    fitText(h("div", "mono", "font:600 " + ns + "px/1.15 " + MONO_FONT + ";letter-spacing:-0.01em;white-space:nowrap", col, esc(name)), null, 13);
    if (dir) h("div", "mono", "margin-top:5px;font:450 " + Math.max(13, ns - 8) + "px/1.2 " + MONO_FONT + ";color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis", col, esc(dir + "/"));
    return { el: el, enter: function (t) { riseIn(el, t, { x: -40, y: 0, d: 0.36 }); sfx("pop", t, -17, 0.9); } };
  };
  // A path in a tree: its folders quiet, its own name in ink.
  function pathHtml(p) {
    var s = String(p);
    var cut = s.replace(/\/+$/, "").lastIndexOf("/") + 1;
    if (/\/$/.test(s)) return '<span style="color:var(--accent)">' + esc(s) + "</span>";
    return '<span style="color:var(--muted)">' + esc(s.slice(0, cut)) + "</span>" + esc(s.slice(cut));
  }
  B.tree = function (e, layer) {
    var el = card(layer, e, "plain");
    panelHead(el, 48, 16, M.owner + "/" + M.repo);
    var n = Math.max(1, e.paths.length);
    var fs = monoFit(e.paths, e.w * U - 64, e.h * U - 48 - 20, 22, 13, 1.7);
    var rh = fs * 1.7;
    var body = h("div", "", "position:absolute;left:0;right:0;top:" + (48 + Math.max(10, (e.h * U - 48 - rh * n) / 2)) + "px", el);
    var rows = [];
    var bars = {};
    e.paths.forEach(function (p) {
      rows.push(h("div", "mono", "position:relative;height:" + rh + "px;padding-left:30px;font:450 " + fs + "px/" + rh + "px " + MONO_FONT + ";letter-spacing:-0.01em;white-space:nowrap", body, pathHtml(p)));
    });
    function bar(i) {
      if (i < 1 || i > rows.length) return null;
      if (!bars[i]) {
        bars[i] = h("div", "hl", "left:12px;right:12px;top:" + (i - 1) * rh + "px;height:" + rh + "px;width:auto", body);
        body.insertBefore(bars[i], body.firstChild);
      }
      return bars[i];
    }
    return {
      el: el,
      rowBar: bar,
      enter: function (t) {
        riseIn(el, t, { y: 26 });
        rows.forEach(function (r, i) { riseIn(r, t + 0.15 + i * 0.04, { x: -14, y: 0, d: 0.26 }); });
        (e.focus || []).forEach(function (i) { var b = bar(i); if (b) tl.fromTo(b, { scaleX: 0 }, { scaleX: 1, duration: 0.3, ease: "power3.out" }, t + 0.5); });
        sfx("pop", t + 0.05, -17, 0.8);
      },
    };
  };
  B.table = function (e, layer) {
    var el = card(layer, e, "plain");
    var cols = Math.max(e.columns.length, Math.max.apply(null, e.rows.map(function (r) { return r.length; }).concat([1])));
    var widths = [];
    for (var c = 0; c < cols; c++) {
      var longest = (e.columns[c] || "").length;
      e.rows.forEach(function (r) { longest = Math.max(longest, (r[c] || "").length); });
      widths.push(Math.max(4, longest));
    }
    var total = widths.reduce(function (a, b) { return a + b; }, 0);
    var n = e.rows.length + 1;
    var rh = Math.min(64, (e.h * U - 16) / n);
    var fs = Math.max(13, Math.min(Math.floor(rh * 0.4), Math.floor((e.w * U - 44 - cols * 20) / (total * MONO))));
    var rows = [];
    var bars = {};
    function row(cells, i, header) {
      var r = h("div", "", "position:absolute;left:0;right:0;top:" + (8 + i * rh) + "px;height:" + rh + "px;display:flex;align-items:center;padding:0 22px;" + (header ? "box-shadow:0 1.5px 0 rgba(66,34,110,0.13),0 3px 0 rgba(255,255,255,0.8);" : ""), el);
      for (var c = 0; c < cols; c++)
        h("div", "mono", "flex:" + widths[c] + ";min-width:0;padding-right:20px;font:" + (header ? 500 : 450) + " " + (header ? Math.max(12, fs - 3) : fs) + "px/1.3 " + MONO_FONT + ";white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:" + (header ? "var(--muted)" : c === 0 ? INK : "var(--ink-2)") + (header ? ";text-transform:uppercase;letter-spacing:0.07em" : ";letter-spacing:-0.01em"), r, esc(cells[c] || ""));
      return r;
    }
    if (e.columns.length) row(e.columns, 0, true);
    e.rows.forEach(function (cells, i) { rows.push(row(cells, i + (e.columns.length ? 1 : 0))); });
    function bar(i) {
      if (!bars[i]) {
        var r = rows[i - 1];
        if (!r) return null;
        bars[i] = h("div", "hl", "left:10px;right:10px;top:" + r.style.top + ";height:" + rh + "px;width:auto", el);
        el.insertBefore(bars[i], el.firstChild);
      }
      return bars[i];
    }
    return {
      el: el,
      rowBar: bar,
      enter: function (t) {
        riseIn(el, t, { y: 26 });
        rows.forEach(function (r, i) { riseIn(r, t + 0.2 + i * 0.07, { x: -12, y: 0, d: 0.28 }); });
        sfx("pop", t + 0.05, -17, 0.8);
      },
    };
  };
  // Bars: keys of their length, laid in channels milled into the slab.
  B.bars = function (e, layer) {
    var el = place(layer, e, "");
    var n = Math.max(1, e.items.length);
    var rh = (e.h * U) / n;
    var max = Math.max.apply(null, e.items.map(function (it) { return Math.abs(it.value); }).concat([1e-9]));
    var labelW = Math.min(e.w * U * 0.36, 12 + 13 * Math.max.apply(null, e.items.map(function (it) { return it.label.length; }).concat([4])));
    var fs = Math.max(15, Math.min(26, Math.floor(rh * 0.36)));
    var trackW = e.w * U - labelW - 16;
    var valueW = Math.max.apply(null, e.items.map(function (it) { return textW(fmt(it.value) + (e.unit ? " " + e.unit : ""), "600 " + fs + "px " + MONO_FONT); }).concat([0]));
    var reach = Math.max(30, Math.min(82, (100 * (trackW - valueW - 28)) / trackW));
    var fills = [];
    e.items.forEach(function (it, i) {
      var r = h("div", "", "position:absolute;left:0;right:0;top:" + i * rh + "px;height:" + rh + "px;display:flex;align-items:center;gap:16px", el);
      h("div", "", "width:" + labelW + "px;flex-shrink:0;text-align:right;font:600 " + fs + "px/1.1 Archivo;letter-spacing:-0.01em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis", r, esc(it.label));
      var bh = Math.min(46, rh * 0.62);
      var track = h("div", "", "position:relative;flex:1;height:" + bh + "px;border-radius:999px;background:var(--well);box-shadow:inset 0 2px 4px rgba(52,22,94,0.14),inset 0 0 0 1.5px rgba(52,22,94,0.05),0 1.5px 0 var(--lip)", r);
      var width = Math.max(0.04, Math.abs(it.value) / max);
      var fill = h("div", "tile pill " + (i === 0 ? "t-accent" : "t-soft"), "position:absolute;left:0;top:0;bottom:0;width:" + width * reach + "%;transform-origin:left center", track);
      h("div", "mono", "position:absolute;left:calc(" + width * reach + "% + 14px);top:50%;transform:translateY(-50%);font:600 " + fs + "px/1 " + MONO_FONT + ";letter-spacing:-0.01em;white-space:nowrap", track, esc(fmt(it.value) + (e.unit ? " " + e.unit : "")));
      fills.push(fill);
    });
    return {
      el: el,
      enter: function (t) {
        tl.fromTo(el, { opacity: 0 }, { opacity: 1, duration: 0.2 }, t);
        fills.forEach(function (f, i) { tl.fromTo(f, { scaleX: 0 }, { scaleX: 1, duration: 0.6, ease: "power3.out" }, t + 0.1 + i * 0.08); });
      },
    };
  };
  // Show the actual figure on its cue. Keep one type size and baseline
  // across changes so a wider value never pushes the label around.
  B.number = function (e, layer, future) {
    var el = place(layer, e, "display:flex;flex-direction:column;justify-content:center");
    var H = e.h * U;
    var counts = future.filter(function (a) { return a.do === "count"; });
    var values = [e.value].concat(counts.map(function (a) { return Number(a.value) || 0; }));
    var size = Math.floor(H * (e.label ? 0.62 : 0.86));
    var host = h("div", "disp", "display:flex;align-items:baseline;font-size:" + size + "px;line-height:1;letter-spacing:-0.04em;white-space:nowrap", el);
    if (e.prefix) h("span", "", "", host, esc(e.prefix));
    var stack = h("div", "", "display:grid", host);
    var rows = values.map(function (value, i) {
      var row = h("div", "", "grid-area:1/1;justify-self:start", stack);
      h("div", "", "opacity:" + (i ? 0 : 1), row, esc(fmt(value)));
      return row;
    });
    var unit = e.suffix && h("span", "it", "font-size:0.5em;letter-spacing:-0.02em;margin-left:0.16em", host, esc(e.suffix));
    if (host.scrollWidth > host.clientWidth) {
      size = Math.floor(size * (host.clientWidth - 1) / host.scrollWidth);
      host.style.fontSize = size + "px";
    }
    var label = e.label && h("div", "", "margin-top:14px;font:500 " + Math.max(16, Math.min(28, Math.floor(H * 0.16))) + "px/1.2 Archivo;color:var(--muted)", el, esc(e.label));
    var reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    var lift = reduced ? 0 : Math.min(18, size * 0.12);
    var current = rows.shift();
    // The grid reserves the widest value. Tuck the unit against the
    // visible one, moving it only when the width actually changes.
    function unitOffset(row) {
      var dx = row.offsetWidth - stack.offsetWidth;
      return Math.abs(dx) < size * 0.05 ? 0 : dx;
    }
    if (unit) gsap.set(unit, { x: unitOffset(current) });
    return {
      el: el,
      enter: function (t) {
        riseIn(el, t, { y: lift, d: 0.36 });
        if (label) tl.fromTo(label, { opacity: 0 }, { opacity: 1, duration: 0.25, ease: "power2.out" }, t + 0.06);
        sfx("tick", t + 0.1, -16);
      },
      count: function (t) {
        var next = rows.shift();
        if (!next || next.textContent === current.textContent) return;
        // Separate the entrance and exit so even back-to-back cues
        // cannot bring an earlier value back into view.
        tl.to(current, { opacity: 0, y: -lift / 2, duration: 0.1, ease: "power1.inOut" }, t);
        riseIn(next.firstChild, t + 0.1, { y: lift, d: 0.25 });
        if (unit && Math.abs(unitOffset(next) - unitOffset(current)) >= size * 0.05) {
          tl.to(unit, { opacity: 0, duration: 0.1, ease: "power1.inOut" }, t);
          tl.set(unit, { x: unitOffset(next) }, t + 0.1);
          tl.to(unit, { opacity: 1, duration: 0.25, ease: "power3.out" }, t + 0.1);
        }
        current = next;
        sfx("tick", t + 0.1, -16);
      },
    };
  };
  // A stamp: a plate struck onto the slab, ringed in its tone.
  B.stamp = function (e, layer) {
    var tone = e.tone === "ok" ? "#0f7a48" : e.tone === "bad" ? "#b4232f" : "#7e22ce";
    var bg = e.tone === "ok" ? "rgba(226,244,233,0.94)" : e.tone === "bad" ? "rgba(251,228,231,0.94)" : "rgba(240,228,254,0.94)";
    var fs = Math.max(20, Math.min(Math.floor(e.h * U * 0.46), Math.floor((e.w * U - 56) / (e.text.length * 0.7))));
    var el = place(layer, e, "display:flex;align-items:center;justify-content:center;padding:0 22px;border-radius:16px;color:" + tone + ";background:" + bg + ";box-shadow:inset 0 0 0 5px " + tone + ",inset 0 0 0 8px rgba(255,255,255,0.55),0 5px 0 rgba(52,22,94,0.12),0 18px 28px -12px rgba(52,22,94,0.4);font:780 " + fs + "px/1 \"Archivo Display\";letter-spacing:0.01em;white-space:nowrap");
    var label = h("span", "", "display:block;min-width:0;max-width:100%;overflow:hidden;text-overflow:ellipsis", el, esc(e.text));
    fitText(label, null, 16);
    return {
      el: el,
      label: label,
      labelHost: el,
      enter: function (t) {
        tl.fromTo(el, { opacity: 0, scale: 1.9, rotation: -12 }, { opacity: 1, scale: 1, rotation: -5, duration: 0.2, ease: "power4.in" }, t);
        sfx("stamp", t + 0.15, -7);
      },
    };
  };
  // A browser: a raised frame around a screen milled into it.
  // One that never holds anything (its content was dropped, or never given)
  // is only its address bar, where its middle was: an empty window is a
  // blank frame.
  var BARE_H = 84;
  B.browser = function (e, layer) {
    var bare = Boolean(e.bare);
    if (bare) e = Object.assign({}, e, { y: e.y + (e.h - BARE_H / U) / 2, h: BARE_H / U });
    var el = card(layer, e, "plain");
    if (!bare) h("div", "", "position:absolute;left:10px;right:10px;top:58px;bottom:10px;border-radius:14px;background:var(--pocket);box-shadow:inset 1.5px 5px 6px rgba(52,22,94,0.1),inset 4px 16px 26px -8px rgba(52,22,94,0.12),inset 0 0 0 1.5px rgba(52,22,94,0.07),0 2px 0 var(--lip)", el);
    var bar = h("div", "", "position:relative;height:" + (bare ? BARE_H : 58) + "px;display:flex;align-items:center;gap:14px;padding:0 18px", el);
    bar.innerHTML = '<div class="dots">' + led("soft", 11) + led("plain", 11) + led("plain", 11) + "</div>";
    // A bare bar is the subject, so its address is set large.
    var fh = bare ? 50 : 34;
    var field = h("div", "mono", "position:relative;flex:1;min-width:0;height:" + fh + "px;border-radius:999px;background:var(--well);box-shadow:inset 0 2px 4px rgba(52,22,94,0.16),inset 0 0 0 1.5px rgba(52,22,94,0.05),0 1.5px 0 var(--lip);overflow:hidden", bar);
    var url = h("div", "", "position:absolute;left:18px;right:18px;top:0;font:450 " + (bare ? 26 : 17) + "px/" + fh + "px " + MONO_FONT + ";letter-spacing:-0.01em;color:var(--ink-2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis", field, esc(e.url || ""));
    return {
      el: el,
      label: url,
      labelHost: field,
      box: bare ? { x: e.x, y: e.y, w: e.w, h: e.h } : null,
      enter: function (t) { riseIn(el, t, { y: 40 }); sfx("pop", t, -17, 0.8); },
    };
  };
  B.request = function (e, layer) {
    var W = e.w * U;
    var H = e.h * U;
    var el = card(layer, e, "plain");
    var headH = e.lines.length ? Math.min(78, H * 0.45) : H;
    var fs = Math.max(15, Math.min(25, Math.floor(headH * 0.32), Math.floor((W - 280) / (Math.max(8, e.url.length) * MONO))));
    var head = h("div", "", "height:" + headH + "px;display:flex;align-items:center;gap:16px;padding:0 20px;" + (e.lines.length ? "box-shadow:0 1.5px 0 rgba(66,34,110,0.13),0 3px 0 rgba(255,255,255,0.8)" : ""), el);
    h("div", "", "padding:8px 14px;border-radius:10px;background:linear-gradient(180deg,#d6b0fe,#c084fc 72%);box-shadow:inset 0 1.5px 0 rgba(255,255,255,0.6),0 0 0 1.5px rgba(91,33,182,0.45),0 3px 0 0 #a670ec,0 3px 0 1.5px rgba(91,33,182,0.45);font:650 " + (fs - 3) + "px/1 " + MONO_FONT + ";color:#12081d", head, esc(e.method));
    h("div", "mono", "flex:1;min-width:0;font:500 " + fs + "px/1.3 " + MONO_FONT + ";letter-spacing:-0.01em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis", head, esc(e.url));
    var status = null;
    if (e.status != null) {
      var ok = e.status < 400;
      status = h("div", "", "display:flex;align-items:center;gap:10px;padding:8px 15px;border-radius:999px;background:" + (ok ? "var(--green-soft)" : "var(--red-soft)") + ";box-shadow:inset 0 0 0 1.5px " + (ok ? "rgba(15,122,72,0.28)" : "rgba(180,35,47,0.28)") + ";color:" + (ok ? "#0f7a48" : "#b4232f") + ";font:650 " + (fs - 3) + "px/1 " + MONO_FONT, head, led(ok ? "ok" : "bad", 10) + "<span>" + esc(e.status) + "</span>");
    }
    var bodyLines = [];
    if (e.lines.length) {
      var bfs = monoFit(e.lines, W - 44, H - headH - 20, 20, 12, 1.5);
      var body = h("div", "", "padding:12px 22px", el);
      e.lines.forEach(function (l) { bodyLines.push(h("div", "mono", "font:450 " + bfs + "px/" + bfs * 1.5 + "px " + MONO_FONT + ";letter-spacing:-0.01em;white-space:pre;color:var(--ink-2)", body, esc(l))); });
    }
    return {
      el: el,
      enter: function (t) {
        riseIn(el, t, { x: -60, y: 0, d: 0.38 });
        if (status) popIn(status, t + 0.35, { from: 0.4 });
        bodyLines.forEach(function (b, i) { tl.fromTo(b, { opacity: 0 }, { opacity: 1, duration: 0.15 }, t + 0.3 + i * 0.05); });
        sfx("pop", t, -17, 0.85);
      },
    };
  };
  B.list = function (e, layer) {
    var el = place(layer, e, "display:flex;flex-direction:column;justify-content:center;gap:16px");
    var n = Math.max(1, e.items.length);
    var fs = Math.max(18, Math.min(34, Math.floor((e.h * U - n * 16) / (n * 1.3)), Math.floor((e.w * U - 44) / (Math.max.apply(null, e.items.map(function (i) { return i.length; }).concat([10])) * 0.52))));
    var dot = Math.max(9, Math.round(fs * 0.36));
    var rows = e.items.map(function (it) {
      return h("div", "", "display:flex;align-items:flex-start;gap:" + Math.round(fs * 0.55) + "px;font:500 " + fs + "px/1.25 Archivo;letter-spacing:-0.01em", el, led("soft", dot, "margin-top:" + Math.round((fs * 1.25 - dot) / 2) + "px") + "<span>" + esc(it) + "</span>");
    });
    return { el: el, enter: function (t) { rows.forEach(function (r, i) { riseIn(r, t + i * 0.1, { x: -16, y: 0, d: 0.3 }); }); } };
  };
  // A real picture from the repository's README (a logo, a screenshot),
  // stored with the film: plan.images maps its id to a same-origin path.
  B.image = function (e, layer) {
    var src = String(own(S.images || {}, e.src) || "");
    // Same-origin paths only: "//host" and "/\host" both leave the origin.
    if (!/^\/(?![\/\\])/.test(src)) return null;
    var el = card(layer, e, "plain");
    var img = h("img", "", "position:absolute;left:14px;right:14px;top:14px;bottom:14px;width:calc(100% - 28px);height:calc(100% - 28px);object-fit:" + (e.fit === "cover" ? "cover" : "contain") + ";border-radius:10px", el);
    img.src = src;
    img.alt = "";
    return {
      el: el,
      enter: function (t) {
        riseIn(el, t, { y: 40, d: 0.5 });
        sfx("pop", t, -17, 0.8);
      },
    };
  };
  // The shapes the server's normalizer allows (src/server/explainer/shots.ts).
  var SHAPES = { path: 1, rect: 1, circle: 1, line: 1, polyline: 1, polygon: 1 };
  B.svg = function (e, layer) {
    var el = place(layer, e, "");
    var svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", e.viewBox);
    svg.setAttribute("width", "100%");
    svg.setAttribute("height", "100%");
    svg.style.overflow = "visible";
    el.appendChild(svg);
    var drawn = [];
    (e.shapes || []).forEach(function (s) {
      // Only drawing primitives: never a <script>, <foreignObject> or <a>.
      if (!own(SHAPES, s.shape)) return;
      var node = document.createElementNS(NS, s.shape);
      ["x", "y", "width", "height", "r", "cx", "cy", "x1", "y1", "x2", "y2", "rx"].forEach(function (k) {
        if (s[k] != null) node.setAttribute(k, s[k]);
      });
      if (s.d) node.setAttribute("d", s.d);
      if (s.points) node.setAttribute("points", s.points);
      node.setAttribute("fill", own(PAINT, s.fill) || "none");
      node.setAttribute("stroke", s.stroke === "none" ? "none" : s.stroke === "accent" ? "#7e22ce" : INK);
      node.setAttribute("stroke-width", "4");
      node.setAttribute("vector-effect", "non-scaling-stroke");
      node.setAttribute("stroke-linecap", "round");
      node.setAttribute("stroke-linejoin", "round");
      svg.appendChild(node);
      drawn.push(node);
    });
    return {
      el: el,
      enter: function (t) {
        drawn.forEach(function (node, i) {
          var at = t + i * 0.05;
          if (/path|line|polyline|polygon/.test(node.tagName) && node.getAttribute("fill") === "none") {
            node.setAttribute("pathLength", "1");
            node.style.strokeDasharray = "1";
            tl.fromTo(node, { strokeDashoffset: 1 }, { strokeDashoffset: 0, duration: 0.5, ease: "power2.inOut" }, at);
          } else tl.fromTo(node, { opacity: 0 }, { opacity: 1, duration: 0.3 }, at);
        });
      },
    };
  };

  // ---------- arrows ----------
  // A moving end redraws its arrows in this many straight tweens.
  var REROUTE_STEPS = 10;
  function buildArrow(e, layer, items, cards) {
    var a = items[e.from];
    var b = items[e.to];
    if (!a || !b) return null;
    // The rects the route was last drawn between, and that route. It keeps
    // clear of every other card the scene will hold, on screen yet or not.
    var ends = { a: rectOf(a), b: rectOf(b) };
    var around = (cards || []).filter(function (c) { return c.id !== e.from && c.id !== e.to; });
    var pts = route(ends.a, ends.b, around);
    var svg = document.createElementNS(NS, "svg");
    svg.setAttribute("class", "wires");
    svg.setAttribute("data-id", e.id);
    svg.setAttribute("data-kind", "arrow");
    layer.insertBefore(svg, layer.firstChild);
    // A channel engraved into the slab: the groove, and under it the lit
    // lip of its lower edge. A highlight inlays the groove in purple.
    function line(kind, stroke, opacity) {
      var node = document.createElementNS(NS, "path");
      node.setAttribute("class", kind);
      node.setAttribute("d", pathOf(pts));
      node.setAttribute("fill", "none");
      node.setAttribute("stroke", stroke);
      node.setAttribute("stroke-opacity", opacity);
      node.setAttribute("stroke-width", "4.5");
      node.setAttribute("stroke-linecap", "round");
      node.setAttribute("stroke-linejoin", "round");
      node.setAttribute("pathLength", "1");
      node.style.strokeDasharray = e.dashed ? "0.02 0.016" : "1";
      node.style.strokeDashoffset = e.dashed ? "0" : "1";
      if (e.dashed) node.style.opacity = 0;
      svg.appendChild(node);
      return node;
    }
    var lip = line("lip", "#ffffff", "0.85");
    lip.setAttribute("transform", "translate(0 1.75)");
    var p = line("cut", GROOVE, "1");
    var cut = [lip, p];
    // One short purple stroke travels just behind the packet. Its length
    // follows the route, so even a right-angle turn keeps the trail on it.
    var trail;
    function flowTrail() {
      if (!trail) {
        trail = line("trail", "#9333ea", "0.92");
        trail.style.strokeDasharray = "0.14 2";
        trail.style.opacity = 0;
        trail.setAttribute("stroke-width", "7");
      }
      return trail;
    }
    function headAt(q) {
      var end = q[q.length - 1];
      var prev = q[q.length - 2];
      var ang = (Math.atan2(end[1] - prev[1], end[0] - prev[0]) * 180) / Math.PI;
      return "translate(" + end[0] + "," + end[1] + ") rotate(" + ang + ")";
    }
    var head = document.createElementNS(NS, "path");
    head.setAttribute("class", "head");
    head.setAttribute("d", "M -14 -9 L 1 0 L -14 9 Z");
    head.setAttribute("fill", GROOVE);
    head.setAttribute("transform", headAt(pts));
    head.style.opacity = 0;
    svg.appendChild(head);
    var nodes = [svg];
    var label = null;
    // The label sits on the route's longest stretch: on the line where the
    // line is long enough to show either side of it, beside the line where
    // it is not.
    var labelW = e.label ? e.label.length * 13 + 24 : 0;
    function labelAt(q) {
      var best = 0;
      var longest = -1;
      for (var i = 1; i < q.length; i++) {
        var len = Math.abs(q[i][0] - q[i - 1][0]) + Math.abs(q[i][1] - q[i - 1][1]);
        if (len > longest + 1) {
          longest = len;
          best = i;
        }
      }
      var p0 = q[best - 1];
      var p1 = q[best];
      var flat = Math.abs(p1[1] - p0[1]) < Math.abs(p1[0] - p0[0]);
      var dx = 0;
      var dy = 0;
      if (flat && longest < labelW + 56) dy = -24;
      else if (!flat && longest < 34 + 44) dx = labelW / 2 + 12;
      return { left: (p0[0] + p1[0]) / 2 - 130 + dx + "px", top: (p0[1] + p1[1]) / 2 - 17 + dy + "px" };
    }
    if (e.label) {
      var at = labelAt(pts);
      label = h("div", "mono", "position:absolute;left:" + at.left + ";top:" + at.top + ";width:260px;text-align:center;font:500 20px/34px 'Martian Mono';letter-spacing:-0.01em;color:var(--muted)", layer, '<span style="background:var(--slab);padding:3px 10px;border-radius:8px;text-shadow:0 1.5px 0 var(--lip)">' + esc(e.label) + "</span>");
      nodes.push(label);
    }
    // Packets ride in their own box, so an arrow that exits takes a packet
    // still running with it.
    var packets = h("div", "", "position:absolute;left:0;top:0", layer);
    nodes.push(packets);
    var home = pts[0];
    var packet = h("div", "", "position:absolute;left:" + (home[0] - 11) + "px;top:" + (home[1] - 11) + "px;width:22px;height:22px;border-radius:50%;background:#a855f7;box-shadow:0 0 0 3px rgba(255,255,255,0.92),0 0 0 4.5px rgba(91,33,182,0.35),0 0 20px 6px rgba(168,85,247,0.5);opacity:0", packets);
    packet.dataset.packet = e.id;
    // The route's bounds (padded to the label's height), for actions that
    // frame or mark the arrow.
    function boxOf(q) {
      var xs = q.map(function (r) { return r[0]; });
      var ys = q.map(function (r) { return r[1]; });
      var x0 = Math.min.apply(null, xs) - 20;
      var y0 = Math.min.apply(null, ys) - 20;
      return { x: x0 / U, y: y0 / U, w: (Math.max.apply(null, xs) + 20 - x0) / U, h: (Math.max.apply(null, ys) + 20 - y0) / U };
    }
    // Packet runs scheduled so far, so a reroute can send later ones the new way.
    var trips = [];
    function flow(t, until) {
      var legs = [];
      var total = 0;
      for (var i = 1; i < pts.length; i++) {
        var len = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
        legs.push(len);
        total += len;
      }
      if (!total || until <= t) return;
      var trip = Math.max(0.5, Math.min(1.1, total / 700));
      var streak = flowTrail();
      var runs = Math.max(1, Math.min(4, Math.floor((until - t) / (trip + 0.2))));
      for (var r = 0; r < runs; r++) {
        var t0 = t + r * (trip + 0.2);
        var keys = [];
        for (var j = 1; j < pts.length; j++) keys.push({ x: pts[j][0] - home[0], y: pts[j][1] - home[1], duration: (trip * legs[j - 1]) / total, ease: "none" });
        trips.push({
          t0: t0,
          trip: trip,
          until: until,
          tweens: [
            tl.set([packet, streak], { opacity: 1 }, t0).recent(),
            tl.fromTo(streak, { strokeDashoffset: 0.14 }, { strokeDashoffset: -0.86, duration: trip, ease: "none", immediateRender: false }, t0).recent(),
            tl.to(streak, { opacity: 0, duration: 0.1 }, t0 + trip).recent(),
            tl.fromTo(packet, { x: pts[0][0] - home[0], y: pts[0][1] - home[1] }, { keyframes: keys, immediateRender: false }, t0).recent(),
            tl.to(packet, { opacity: 0, duration: 0.1 }, t0 + trip).recent(),
          ],
        });
      }
    }
    return {
      el: svg,
      nodes: nodes,
      arrow: true,
      from: a,
      to: b,
      box: boxOf(pts),
      highlight: function (t) {
        tl.to(p, { attr: { stroke: "#9333ea" }, duration: 0.25 }, t);
        tl.to(head, { attr: { fill: "#9333ea" }, duration: 0.25 }, t);
      },
      pulse: function (t) {
        tl.to(p, { attr: { "stroke-width": 8 }, duration: 0.15, yoyo: true, repeat: 1, ease: "power2.out" }, t);
      },
      enter: function (t) {
        if (e.dashed) tl.fromTo(cut, { opacity: 0 }, { opacity: 1, duration: 0.3 }, t);
        else tl.fromTo(cut, { strokeDashoffset: 1 }, { strokeDashoffset: 0, duration: 0.38, ease: "power2.inOut" }, t);
        tl.fromTo(head, { opacity: 0 }, { opacity: 1, duration: 0.1 }, t + 0.3);
        if (label) riseIn(label, t + 0.25, { y: 8, d: 0.25 });
      },
      flow: flow,
      // An end moved (its pos is already the new one): redraw the route
      // between the ends as they travel, on the move's own clock, and send
      // packets not yet under way the new way. Returns the new bounds.
      reroute: function (t, d, ease) {
        var from = ends;
        var to = { a: rectOf(a), b: rectOf(b) };
        ends = to;
        pts = route(to.a, to.b);
        // The route between the ends where they are at each step of the
        // move's ease, joined by linear tweens. Only tweens, no callbacks: a
        // seek runs none, and the stage is driven by seeks.
        var curve = gsap.parseEase(ease);
        var steps = [];
        for (var i = 0; i <= REROUTE_STEPS; i++) {
          var k = curve(i / REROUTE_STEPS);
          var q = square(route(lerpRect(from.a, to.a, k), lerpRect(from.b, to.b, k)));
          steps.push({ d: pathOf(q), head: headAt(q), label: labelAt(q) });
        }
        var step = d / REROUTE_STEPS;
        for (var s = 0; s < REROUTE_STEPS; s++) {
          var was = steps[s];
          var now = steps[s + 1];
          var when = t + s * step;
          tl.fromTo(trail ? cut.concat(trail) : cut, { attr: { d: was.d } }, { attr: { d: now.d }, duration: step, ease: "none", immediateRender: false }, when);
          tl.fromTo(head, { attr: { transform: was.head } }, { attr: { transform: now.head }, duration: step, ease: "none", immediateRender: false }, when);
          if (label) tl.fromTo(label, { left: was.label.left, top: was.label.top }, { left: now.label.left, top: now.label.top, duration: step, ease: "none", immediateRender: false }, when);
        }
        var until = null;
        var flying = false;
        trips = trips.filter(function (run) {
          if (run.t0 < t) {
            if (run.t0 + run.trip > t) flying = true;
            return true;
          }
          until = run.until;
          run.tweens.forEach(function (tw) { tl.remove(tw); });
          return false;
        });
        // A packet under way when the ends start moving leaves the old route.
        if (flying) tl.to([packet, trail], { opacity: 0, duration: 0.1 }, t);
        if (until != null && until > t + d) flow(t + d, until);
        return boxOf(pts);
      },
    };
  }

  // ---------- actions ----------
  // Every node that belongs to an item (its body, an arrow's label and packets,
  // badges and strikes added later) with where it was drawn, so dim, exit,
  // shake and move treat the item as one thing.
  function adopt(item, el) {
    item.nodes.push({ el: el, home: { x: item.pos.x, y: item.pos.y } });
  }
  function nodesOf(item) {
    return item.nodes.map(function (n) { return n.el; });
  }
  function badge(item, good, t) {
    var r = rectOf(item);
    var el = h("div", "badge " + (good ? "ok" : "bad"), "left:" + (r.x + r.w - 26) + "px;top:" + (r.y - 22) + "px;width:52px;height:52px;z-index:4", item.layer, good ? CHECK : CROSS);
    adopt(item, el);
    popIn(el, t, { from: 0.2, ease: "back.out(3)" });
    sfx("pop", t, -16);
  }
  function camTo(sc, v, t, d) {
    if (t == null) sc.initialView = v;
    else sc.moves.push({ t: Math.max(sc.tIn, t), view: v, duration: d || 0.9 });
    sc.view = v;
  }
  // Compile a single camera track once the next cue is known. Overlapping
  // GSAP tweens would disagree on position after a seek or at an MP4 seam.
  function frameScene(sc) {
    var current = sc.initialView;
    tl.set(sc.cam, { scale: current.s, x: current.x, y: current.y }, sc.tIn);
    var moves = sc.moves.sort(function (a, b) { return a.t - b.t; });
    moves.forEach(function (move, i) {
      var end = moves[i + 1] ? moves[i + 1].t : sc.tOut;
      var duration = Math.min(move.duration, end - move.t);
      // Skip a fleeting intermediate framing. Use the time for the next
      // destination instead of whipping the camera through both.
      if (duration < 0.42 && moves[i + 1]) {
        moves[i + 1].t = move.t;
        return;
      }
      var v = move.view;
      if (duration <= 0 || (v.x === current.x && v.y === current.y && v.s === current.s)) return;
      tl.fromTo(sc.cam, { scale: current.s, x: current.x, y: current.y },
        { scale: v.s, x: v.x, y: v.y, duration: duration, ease: "power2.inOut", immediateRender: false }, move.t);
      current = v;
    });
  }
  // An arrival already emphasizes the card. A second scale tween here
  // would capture a mid-bounce size that depends on the seek direction.
  function emphasize(it, t, scale) {
    if (t < it.t + 0.36) return;
    tl.fromTo(it.el, { scale: 1 }, { scale: scale, duration: 0.15, yoyo: true, repeat: 1, ease: "power2.out", immediateRender: false }, t);
  }
  function applyAction(a, t, sc) {
    var items = sc.items;
    var targets = (a.target || []).map(function (id) { return items[id]; }).filter(Boolean);
    var first = targets[0];
    switch (a.do) {
      case "highlight":
        if (!first) return;
        if (first.built.highlight) first.built.highlight(t);
        else if (first.built.bar && a.lines && a.lines.length) {
          a.lines.forEach(function (n) { var b = first.built.bar(n); if (b) tl.fromTo(b, { scaleX: 0 }, { scaleX: 1, duration: 0.3, ease: "power3.out" }, t); });
        } else if (first.built.rowBar && a.rows && a.rows.length) {
          a.rows.forEach(function (n) { var b = first.built.rowBar(n); if (b) tl.fromTo(b, { scaleX: 0 }, { scaleX: 1, duration: 0.3, ease: "power3.out" }, t); });
        } else if (first.built.dark) {
          tl.fromTo(first.el, { boxShadow: TERM_REST }, { boxShadow: TERM_LIT, duration: 0.25, immediateRender: false }, t);
          emphasize(first, t, 1.03);
        } else {
          // A part lights up in its own tone; anything else gets a lit plate.
          var tone = first.el.dataset.tone;
          if (!tone) tl.set(first.el, { borderRadius: 16 }, t);
          tl.to(first.el, { backgroundColor: TONE_LIT[tone] || "rgba(233,213,255,0.9)", duration: 0.25 }, t);
          emphasize(first, t, 1.05);
        }
        sfx("tick", t, -17);
        break;
      case "dim":
        targets.forEach(function (it) { tl.to(nodesOf(it), { opacity: 0.28, duration: 0.3 }, t); });
        break;
      case "restore":
        targets.forEach(function (it) {
          tl.to(nodesOf(it), { opacity: 1, duration: 0.3 }, t);
          it.gone = false;
        });
        break;
      case "exit":
        targets.forEach(function (it) {
          // A slot replacement may already have sent this card out.
          if (it.gone && it.goneAt <= t) return;
          tl.to(nodesOf(it), { opacity: 0, duration: 0.25, ease: "power2.in" }, t);
          // An arrow spans the canvas; shrinking it would slide it sideways.
          if (!it.arrow) tl.to(it.el, { scale: 0.9, duration: 0.25, ease: "power2.in" }, t);
          it.gone = true;
          it.goneAt = t;
          // An arrow leaves with either of its ends: a line to nothing reads
          // as a mistake.
          Object.keys(items).forEach(function (id) {
            var arrow = items[id];
            if (!arrow.arrow || arrow.gone || (arrow.built.from !== it && arrow.built.to !== it)) return;
            tl.to(nodesOf(arrow), { opacity: 0, duration: 0.25, ease: "power2.in" }, t);
            arrow.gone = true;
            arrow.goneAt = t;
          });
        });
        break;
      case "strike":
        if (!first) return;
        var r = rectOf(first);
        var line = h("div", "", "position:absolute;left:" + (r.x + 10) + "px;top:" + (r.y + r.h / 2 - 2) + "px;width:" + (r.w - 20) + "px;height:5px;border-radius:3px;background:#b4232f;box-shadow:0 1.5px 0 rgba(255,255,255,0.7);transform-origin:left center;z-index:4", first.layer);
        adopt(first, line);
        tl.fromTo(line, { scaleX: 0 }, { scaleX: 1, duration: 0.3, ease: "power2.out" }, t);
        tl.to(first.el, { opacity: 0.55, duration: 0.3 }, t + 0.1);
        (first.strikes = first.strikes || []).push(line);
        sfx("tick", t, -16);
        break;
      case "pulse":
        targets.forEach(function (it) {
          if (it.built.pulse) it.built.pulse(t);
          else emphasize(it, t, 1.07);
        });
        sfx("tick", t, -17);
        break;
      case "shake":
        // Relative, so an element moved earlier shakes where it now stands.
        if (first) tl.to(nodesOf(first), { x: "+=10", duration: 0.05, yoyo: true, repeat: 5, ease: "none" }, t);
        break;
      case "check":
      case "cross":
        if (first) badge(first, a.do === "check", t);
        break;
      case "replace":
        if (!first || !first.swaps || !first.swaps.length) return;
        var next = first.swaps.shift();
        var old = first.current;
        // New words are not struck out: a replacement clears any strike.
        if (first.strikes && first.strikes.length) {
          var struck = first.strikes;
          tl.to(struck, { opacity: 0, duration: 0.2 }, t);
          tl.to(first.el, { opacity: 1, duration: 0.25 }, t + 0.1);
          first.nodes = first.nodes.filter(function (n) { return struck.indexOf(n.el) < 0; });
          first.strikes = [];
        }
        tl.to(old, { opacity: 0, y: -22, duration: 0.2, ease: "power2.in" }, t);
        tl.fromTo(next, { opacity: 0, y: 22 }, { opacity: 1, y: 0, duration: 0.28, ease: "power3.out" }, t + 0.12);
        first.current = next;
        sfx("tick", t, -17);
        break;
      case "count":
        if (first && first.built.count) first.built.count(t);
        break;
      case "move":
        if (!first || first.arrow) return;
        first.nodes.forEach(function (n) {
          tl.to(n.el, { x: (Number(a.x) - n.home.x) * U, y: (Number(a.y) - n.home.y) * U, duration: 0.55, ease: "power3.inOut" }, t);
        });
        first.pos = { x: Number(a.x), y: Number(a.y), w: first.pos.w, h: first.pos.h };
        // Arrows joined to it follow on the same tween, packets included.
        Object.keys(items).forEach(function (id) {
          var it = items[id];
          if (it.arrow && (it.built.from === first || it.built.to === first)) it.pos = it.built.reroute(t, 0.55, "power3.inOut");
        });
        break;
      case "type":
        if (!first || !first.built.pending || !first.built.pending.length) return;
        var n = first.built.pending.shift();
        tl.set(n.lineNumber ? [n, n.lineNumber] : n, { opacity: 1 }, t);
        var typing = Math.min(0.6, 0.05 + (n.textContent || "").length * 0.015, sc.tOut - t - 0.45);
        if (typing > 0.12) typeIn(n, t, typing);
        sfx("tick", t, -18);
        break;
      case "flow":
        // Packets never run along an arrow before it is drawn: they would
        // float across empty slab.
        if (first && first.built.flow) first.built.flow(Math.max(t, first.t + 0.45), sc.tOut - 0.3);
        break;
      case "scan":
        if (!first) return;
        var rr = rectOf(first);
        var bar = h("div", "", "position:absolute;left:" + rr.x + "px;top:" + (rr.y - 10) + "px;width:6px;height:" + (rr.h + 20) + "px;border-radius:3px;background:#9333ea;box-shadow:0 0 36px 12px rgba(147,51,234,0.3);z-index:5;opacity:0", first.layer);
        tl.fromTo(bar, { x: 0, opacity: 1 }, { x: rr.w, duration: 0.9, ease: "power1.inOut", immediateRender: false }, t);
        tl.to(bar, { opacity: 0, duration: 0.15 }, t + 0.9);
        break;
      case "focus":
        if (!targets.length) return;
        var view = focusView(targets, sc);
        // A push-in that would barely zoom past the framing is skipped.
        if (!view || view.s < sc.view.s * 1.08) break;
        camTo(sc, { s: view.s, x: F.fx - view.s * view.cx, y: F.fy - view.s * view.cy }, t, 0.75);
        sc.focused = true;
        break;
      case "reset":
        camTo(sc, autoView(sc), t, 0.65);
        sc.focused = false;
        break;
    }
  }

  // ---------- assemble ----------
  // Offline renders paint on the CPU, where any motion that spans the whole
  // frame (background drift, glow pulse, scene drift) repaints every pixel of
  // every frame; they are near invisible after compression, so renders hold them.
  var RENDER = document.documentElement.classList.contains("render");
  if (!RENDER) {
    tl.fromTo("#bg-glow", { scale: 1, opacity: 0.85 }, { scale: 1.12, opacity: 1, duration: 5, ease: "sine.inOut", yoyo: true, repeat: Math.max(0, Math.floor(DUR / 5) - 1) }, 0);
  }

  scenes.forEach(function (sc, k) {
    var sec = h("section", "scene", "", stage);
    var inner = h("div", "inner", "", sec);
    var drift = h("div", "", "position:absolute;inset:0;transform-origin:50% 46%", inner);
    var cam = h("div", "", "position:absolute;left:0;top:0;width:" + F.w + "px;height:" + F.h + "px;transform-origin:0 0", drift);
    // The camera: a still (stage.js restTime) may catch it mid-move.
    cam.setAttribute("data-camera", "");
    sc.cam = cam;
    sc.items = dict();
    sc.view = sc.initialView = { s: 1, x: 0, y: 0 };
    sc.moves = [];
    tl.set(sec, { visibility: "visible" }, sc.tIn);
    transitionIn(inner, sc.transition, sc.tIn);
    if (!RENDER) tl.fromTo(drift, { scale: 1 }, { scale: 1.015, duration: Math.max(0.5, sc.tOut - sc.tIn), ease: "none" }, sc.tIn);
    // The next subject starts on the cut. Keep the outgoing one visible
    // through its first frames, including the handoff to the closing line.
    var next = scenes[k + 1];
    var exit = sc.tOut + (next && next.transition === "cut" ? 0.09 : CROSSFADE);
    transitionOut(inner, next ? next.transition : "zoom", exit);
    tl.set(sec, { visibility: "hidden" }, exit);
    sound.scene(k);
    if (k > 0) sfx("whoosh", sc.tIn - 0.04, -17, 1, true);

    // Actions that later need prepared DOM (swaps, counts, typed lines).
    var future = dict();
    sc.beats.forEach(function (bi) {
      beats[bi].actions.forEach(function (a) {
        (a.target || []).forEach(function (id) { (future[id] = future[id] || []).push(a); });
      });
    });

    // Every card the scene will hold, for arrows to route around. A browser
    // window frames other cards, so arrows may cross it.
    var cards = [];
    sc.beats.forEach(function (bi) {
      beats[bi].elements.forEach(function (e) {
        if (e.kind !== "arrow" && e.kind !== "browser") cards.push({ id: e.id, x: e.x * U, y: e.y * U, w: e.w * U, h: e.h * U });
      });
    });
    // Browser windows nothing in the scene sits inside.
    var bare = dict();
    sc.beats.forEach(function (bi) {
      beats[bi].elements.forEach(function (e) {
        if (e.kind !== "browser") return;
        var held = cards.some(function (c) {
          var cx = c.x + c.w / 2, cy = c.y + c.h / 2;
          return cx > e.x * U && cx < (e.x + e.w) * U && cy > e.y * U && cy < (e.y + e.h) * U;
        });
        if (!held) bare[e.id] = true;
      });
    });

    var empty = true, needsSubject = true;
    sc.beats.forEach(function (bi, j) {
      var beat = beats[bi];
      var floor = j === 0 ? sc.tIn + 0.3 : TB[bi].start - 0.05;
      // Cue times follow the plan's order, but every arrow is built after the
      // elements it joins, wherever the designer listed it.
      var stagger = 0;
      // A feed cut's first frame already shows its opening beat.
      var opening = FEED && k === 0 && j === 0;
      var timed = beat.elements.map(function (e) {
        if (opening) return { e: e, t: 0 };
        var cued = cueTime(bi, e.at);
        var at = cued == null ? TB[bi].start + 0.06 + 0.13 * stagger++ : cued - 0.04;
        // Nothing arrives too late to be seen before its scene leaves.
        return { e: e, t: Math.max(floor, Math.min(at, sc.tOut - MIN_SHOWN)) };
      });
      // Some older plans lost their opening shot during validation. Bring
      // their first real subject forward, keeping the other cues intact.
      var firstSubject = needsSubject;
      if (needsSubject) {
        var anchor = null;
        timed.forEach(function (x) {
          if (isSubject(x.e) && (!anchor || x.t < anchor.t)) anchor = x;
        });
        if (anchor) {
          needsSubject = false;
          anchor.t = sc.tIn;
        }
        // The window and the subject inside it appear together.
        timed.forEach(function (x) { if (x.e.kind === "browser") x.t = sc.tIn; });
      }
      var arrowsLast = timed.filter(function (x) { return x.e.kind !== "arrow"; }).concat(timed.filter(function (x) { return x.e.kind === "arrow"; }));
      arrowsLast.forEach(function (x) {
        var e = x.e;
        var t = x.t;
        var built;
        if (e.kind === "arrow") {
          built = buildArrow(e, cam, sc.items, cards);
          // Never drawn before both of its ends are on screen.
          if (built) t = Math.max(t, sc.items[e.from].t, sc.items[e.to].t);
        } else if (B[e.kind]) built = B[e.kind](bare[e.id] ? Object.assign({}, e, { bare: true }) : e, cam, future[e.id] || []);
        if (!built) return;
        empty = false;
        var pos = built.box || { x: e.x, y: e.y, w: e.w, h: e.h };
        var item = { built: built, el: built.el, t: t, arrow: Boolean(built.arrow), pos: pos, layer: cam, nodes: [] };
        (built.nodes || [built.el]).forEach(function (n) { adopt(item, n); });
        if (built.label && built.labelHost) {
          var swaps = (future[e.id] || []).filter(function (a) { return a.do === "replace"; });
          item.current = built.label;
          var host = built.labelHost;
          if (getComputedStyle(host).position === "static") host.style.position = "relative";
          var lab = built.label;
          item.swaps = swaps.map(function (a) {
            var clone = lab.cloneNode(false);
            clone.innerHTML = built.face ? built.face(a.text) : e.kind === "heading" ? accentHtml(a.text) : esc(a.text);
            clone.style.position = "absolute";
            clone.style.margin = "0";
            clone.style.left = lab.offsetLeft + "px";
            clone.style.top = lab.offsetTop + "px";
            clone.style.width = Math.max(lab.offsetWidth, 40) + "px";
            if (e.kind === "chip" || e.kind === "stamp") clone.style.textAlign = "center";
            clone.style.opacity = 0;
            host.appendChild(clone);
            // Replacement text is often longer than the original: give it the
            // host's whole inner width (centered pills stay centered), then fit.
            var hs = getComputedStyle(host);
            var padL = parseFloat(hs.paddingLeft) || 0;
            var room = host.clientWidth - padL - (parseFloat(hs.paddingRight) || 0);
            if (e.kind === "chip" || e.kind === "stamp") {
              clone.style.left = padL + "px";
              clone.style.width = room + "px";
            } else clone.style.width = Math.max(lab.offsetWidth, host.clientWidth - lab.offsetLeft - (parseFloat(hs.paddingRight) || 0)) + "px";
            fitText(clone, host.clientHeight - lab.offsetTop, 12);
            // A replacement with fewer lines stands where the middle of the
            // old label was, not at its top.
            if (e.kind === "box" && clone.offsetHeight < lab.offsetHeight) clone.style.top = lab.offsetTop + (lab.offsetHeight - clone.offsetHeight) / 2 + "px";
            return clone;
          });
        }
        // A part that lands in another's place (a slot two of them take)
        // sends that one out as it arrives: two parts never stand one on
        // top of the other. A stamp is meant to land on things.
        if (!item.arrow && e.kind !== "stamp" && e.kind !== "browser") {
          var r = rectOf(item);
          Object.keys(sc.items).forEach(function (id) {
            var old = sc.items[id];
            if (old.arrow || old.gone || old.t >= t || old.el.dataset.kind === "browser") return;
            var q = rectOf(old);
            var ix = Math.max(0, Math.min(r.x + r.w, q.x + q.w) - Math.max(r.x, q.x));
            var iy = Math.max(0, Math.min(r.y + r.h, q.y + q.h) - Math.max(r.y, q.y));
            var both = ix * iy;
            var a1 = r.w * r.h;
            var a2 = q.w * q.h;
            if (both >= 0.6 * Math.min(a1, a2) && both >= 0.3 * Math.max(a1, a2)) applyAction({ do: "exit", target: [id] }, t - 0.02, sc);
          });
        }
        sc.items[e.id] = item;
        built.enter(t);
        // An arrow marked "flow" runs packets once drawn, unless a flow action
        // starts them on a later word.
        if (e.flow && built.flow && !(future[e.id] || []).some(function (a) { return a.do === "flow"; })) built.flow(t + 0.45, sc.tOut - 0.3);
      });
      // Every beat is framed as it starts, unless the camera is pushed in and
      // nothing new appears (a focus holds across such beats).
      // Something that arrives late in a long beat is framed when it comes:
      // until then the camera holds what is on screen, not the empty room
      // it will take (unless the beat moves the camera itself).
      if (!(j > 0 && sc.focused && !beat.elements.length)) {
        var shown = firstSubject ? sc.tIn : TB[bi].start;
        var late = null;
        beat.elements.forEach(function (e) {
          var it = sc.items[e.id];
          if (it && !it.arrow && it.t > shown + LATE_FRAME && (late == null || it.t < late)) late = it.t;
        });
        if (late != null && !beat.actions.some(function (a) { return a.do === "focus" || a.do === "reset"; })) {
          camTo(sc, autoView(sc, late - 0.31), firstSubject ? null : TB[bi].start - 0.3);
          camTo(sc, autoView(sc), late - 0.3, 0.8);
        } else camTo(sc, autoView(sc), firstSubject ? null : TB[bi].start - 0.3);
        sc.focused = false;
      }
      var left = null;
      beat.actions.forEach(function (a) {
        var cued = cueTime(bi, a.at);
        var t = Math.max(floor + 0.35, cued == null ? (TB[bi].start + TB[bi].end) / 2 : cued - 0.03);
        // Finish a typed line while there is still time to read it, including
        // the shorter last scene of a feed cut. Never type into a hidden panel.
        if (a.do === "type") {
          var panel = sc.items[a.target[0]];
          if (panel) t = Math.max(panel.t, Math.min(t, sc.tOut - 1.1));
        } else t = Math.min(t, sc.tOut - 0.35);
        applyAction(a, t, sc);
        if (a.do === "exit") left = left == null ? t : Math.max(left, t);
        else if (a.do === "focus" || a.do === "reset") left = null;
      });
      // What is left after something leaves is framed again, so the scene
      // never sits small beside the space it left.
      if (left != null && !sc.focused && left + 0.9 < sc.tOut) camTo(sc, autoView(sc), left + 0.1, 0.7);
    });

    frameScene(sc);
    // A scene the designer never delivered still says its line on screen.
    if (empty) {
      var fallback = sc.beats.map(function (bi) { return beats[bi].narration; }).join(" ");
      var spot = F.h > F.w ? { x: F.L / U, y: F.TOP / U + 0.4, w: (F.R - F.L) / U, h: Math.min(6, (F.BOT - F.TOP) / U - 0.8) } : { x: 1, y: 2.2, w: 14, h: 4.5 };
      var built = B.heading(Object.assign({ text: fallback }, spot), cam);
      built.enter(sc.tIn);
    }
  });

  // ---------- chrome: repo label, progress hairline, end card ----------
  var label = document.getElementById("brand");
  label.innerHTML = K.glyph(38) +
    '<span style="font:650 25px/1 Archivo;letter-spacing:-0.02em;color:var(--ink)">GitDiagram</span>' +
    '<i style="width:1.5px;height:24px;background:rgba(66,34,110,0.18);box-shadow:1.5px 0 0 rgba(255,255,255,0.85)"></i>' +
    '<span class="mono" style="overflow:hidden;text-overflow:ellipsis;font:500 21px/1 \'Martian Mono\';letter-spacing:-0.01em;color:var(--ink-2)">' + esc(M.owner + "/" + M.repo) + "</span>";
  riseIn(label, 0.2, { y: -14, d: 0.5 });
  tl.to(label, { opacity: 0, duration: 0.3 }, endAt - 0.1);

  var rail = document.getElementById("rail");
  var hair = h("div", "", "position:absolute;left:0;bottom:0;width:" + F.w + "px;height:6px;background:linear-gradient(90deg,#c084fc,#9333ea);box-shadow:0 -1.5px 0 rgba(91,33,182,0.25);transform-origin:left center", rail);
  tl.fromTo(hair, { scaleX: 0 }, { scaleX: 1, duration: DUR, ease: "none" }, 0);

  var end = h("section", "scene", "", stage);
  // A tall frame keeps the end card inside the area its captions leave free.
  var tall = F.h > F.w;
  var endPad = tall ? F.L + 20 : 150;
  var endRight = tall ? F.w - F.R + 20 : endPad;
  var endW = F.w - endPad - endRight;
  var endInner = h("div", "inner", "display:flex;flex-direction:column;justify-content:center;padding:0 " + endRight + "px 0 " + endPad + "px" + (tall ? ";top:" + F.TOP + "px;bottom:" + (F.h - F.BOT) + "px" : ""), end);
  var outro = S.outro || S.title;
  var os = fitSize(outro.replace(/\*/g, ""), DISPLAY, endW, tall ? 620 : 420, 1.04, tall ? 120 : 136, tall ? 52 : 60);
  var line = h("div", "disp", "font-size:" + os + "px;line-height:1.04;max-width:" + endW + "px", endInner);
  var words = accentWords(outro).map(function (w) {
    var sp = h("span", "hw", "", line, w);
    line.appendChild(document.createTextNode(" "));
    return sp;
  });
  // Tall cuts keep the address in full, wrapped inside the control rail.
  var sign = tall
    ? h("div", "", "margin-top:60px;display:flex;align-items:center;gap:22px;transform-origin:0 50%", endInner, K.glyph(64) + '<span class="mono" style="font:500 40px/1.15 \'Martian Mono\';letter-spacing:-0.02em;color:var(--accent);min-width:0;overflow-wrap:anywhere">' + (FEED ? "gitdiagram.com/" : "github.com/") + esc(M.owner) + "/<wbr>" + esc(M.repo) + "</span>")
    : h("div", "plate", "margin-top:64px", endInner, K.glyph(46) + '<span class="mono" style="overflow:hidden;text-overflow:ellipsis;font:500 26px/1 \'Martian Mono\';letter-spacing:-0.01em;color:var(--ink)">github.com/' + esc(M.owner + "/" + M.repo) + '</span><i style="width:1.5px;height:28px;background:rgba(66,34,110,0.18);box-shadow:1.5px 0 0 rgba(255,255,255,0.85)"></i><span style="font:500 24px/1 Archivo;color:var(--muted)">made with GitDiagram</span>');
  tl.set(end, { visibility: "visible" }, endAt);
  words.forEach(function (sp, k) { tl.fromTo(sp, { opacity: 0, y: 40 }, { opacity: 1, y: 0, duration: 0.5, ease: "power3.out" }, endAt + k * 0.06); });
  riseIn(sign, endAt + 0.5, { y: 20, d: 0.5 });

  sound.mix();
  tl.to({}, { duration: 0.01 }, DUR - 0.01);
  window.__timelines.main = tl;
}
Promise.all(
  ['500 32px "Archivo"', '640 32px "Archivo Display"', '500 32px "Martian Mono"'].map(function (f) {
    return document.fonts.load(f);
  }),
).then(build);
