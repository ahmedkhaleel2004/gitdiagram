// The stage. In the live player the parent page owns audio and the clock; this
// frame only builds the scene timeline from the plan it is sent and seeks it on
// request. The MP4 renderer drives the same stage frame by frame.
(function () {
  window.__timelines = {};
  var timeline = null;
  var failed = false;
  // The frame URL carries the engine version so a deploy never meets a stale engine.
  var version = new URLSearchParams(window.location.search).get("v") || "0";
  var captions = null;
  // A captions toggle that arrives before the timeline is built waits here.
  var captionsWanted = null;
  // The tall reel canvas ({ w, h }), once a reel is loaded.
  var reel = null;

  function post(message) {
    window.parent.postMessage(message, window.location.origin);
  }

  function fail(message) {
    if (failed || timeline) return;
    failed = true;
    post({ type: "error", message: String(message || "Stage error").slice(0, 300) });
  }

  function el(tag, id, parent, text) {
    var node = document.createElement(tag);
    if (id) node.id = id;
    if (text != null) node.textContent = text;
    (parent || document.body).appendChild(node);
    return node;
  }

  // The GitDiagram mark, filling its box (kit.js draws it).
  function glyph() {
    return window.ShotKit.glyph();
  }

  // ---------- captions: the current beat's words, lit as they are spoken ----------
  function setupCaptions(host) {
    captions = { box: el("div", "captions", host), beat: -1, words: [], lit: [], on: true, shown: null, chunks: null, chunk: -1 };
  }

  // Reels show a few words at a time, like a phone video's captions: a beat's
  // words in runs short enough for two lines, broken after punctuation.
  var CHUNK_CHARS = 30;
  function chunksOf(words) {
    var chunks = [];
    var run = [];
    var length = 0;
    words.forEach(function (word, k) {
      if (run.length && length + 1 + word.length > CHUNK_CHARS) {
        chunks.push(run);
        run = [];
        length = 0;
      }
      run.push(k);
      length += (length ? 1 : 0) + word.length;
      if (/[.,;:?!\u2014\u2026]$/.test(word) && length > CHUNK_CHARS / 2) {
        chunks.push(run);
        run = [];
        length = 0;
      }
    });
    if (run.length) chunks.push(run);
    return chunks;
  }

  // The latest beat that has started holds the caption, a little past its end
  // (a pause keeps the line up), until the next one starts.
  function captionBeat(t) {
    var beats = window.TIMING.beats;
    for (var i = beats.length - 1; i >= 0; i--) {
      if (t >= beats[i].start - 0.12) return t <= beats[i].end + 0.35 ? i : -1;
    }
    return -1;
  }

  // Runs every frame: the DOM is only written when something changed.
  function showCaptions(shown) {
    if (captions.shown === shown) return;
    captions.shown = shown;
    captions.box.style.opacity = shown ? "1" : "0";
  }

  function updateCaptions(t) {
    if (!captions) return;
    var index = captionBeat(t);
    if (!captions.on || index < 0) {
      showCaptions(false);
      return;
    }
    var beat = window.TIMING.beats[index];
    // Timing words line up with the narration's whitespace-separated words.
    var timed = beat.words;
    var spokenAt = function (k) {
      return timed[k] ? timed[k].s <= t : t >= beat.end;
    };
    if (index !== captions.beat) {
      captions.beat = index;
      captions.chunk = -1;
      var text = String((window.SPEC.beats[index] || {}).narration || "");
      var words = text.split(/\s+/).filter(Boolean);
      captions.all = words;
      captions.chunks = reel ? chunksOf(words) : [words.map(function (_, k) { return k; })];
    }
    // The latest run whose first word has been said.
    var chunk = 0;
    for (var c = captions.chunks.length - 1; c > 0; c--) {
      if (spokenAt(captions.chunks[c][0])) {
        chunk = c;
        break;
      }
    }
    if (chunk !== captions.chunk) {
      captions.chunk = chunk;
      captions.box.textContent = "";
      captions.words = captions.chunks[chunk].map(function (k, i) {
        if (i) captions.box.appendChild(document.createTextNode(" "));
        return el("span", "", captions.box, captions.all[k]);
      });
      captions.lit = captions.words.map(function () {
        return null;
      });
    }
    var run = captions.chunks[chunk];
    captions.words.forEach(function (span, i) {
      var spoken = spokenAt(run[i]);
      // In a reel the word being said stands out from those already said.
      var state = spoken ? (reel && (i === run.length - 1 || !spokenAt(run[i + 1])) ? "on now" : "on") : "";
      if (captions.lit[i] === state) return;
      captions.lit[i] = state;
      span.className = state;
    });
    showCaptions(true);
  }

  // ---------- vertical (9:16) frame for Shorts, Reels and TikTok ----------
  function setupVertical() {
    document.documentElement.classList.add("vertical");
    var meta = window.META || {};
    var top = el("div", "vtop");
    var repo = el("div", "vrepo", top);
    el("span", "vglyph", repo).innerHTML = glyph();
    el("span", "", repo, (meta.owner || "") + "/" + (meta.repo || ""));
    var title = el("div", "vtitle", top, String((window.SPEC || {}).title || meta.repo || ""));
    // Largest size at which the title fits on one line; ellipsis only as a last resort.
    for (var size = 116; size > 64 && title.scrollWidth > title.clientWidth; size -= 4) title.style.fontSize = size + "px";
    el("div", "vsub", top, "explained in about a minute");
    var captionHost = el("div", "vcaptions");
    el("div", "vfoot", null, "gitdiagram.com/" + (meta.owner || "") + "/" + (meta.repo || ""));
    return captionHost;
  }

  // ---------- reel: a tall canvas that fills a phone screen ----------
  // The page lays its own buttons and text over the frame's edges and says
  // how much of each edge they cover (CSS pixels); the scene keeps clear of
  // them and of the captions, which sit just above the bottom ones.
  var REEL_W = 1080;
  var CAPTION_ROOM = 190;
  var CAPTION_GAP = 44;

  // ---------- feed cut: the vertical MP4 for Shorts, Reels and TikTok ----------
  // It has no page around it, so it carries its own header under the
  // platform's top bar: the film's address and a headline, wrapped to fit
  // (never cut short), above the scene.
  var FEED_TAG = 44;
  var FEED_TAG_GAP = 18;
  var FEED_HEADLINE_H = 200;
  var FEED_HEAD_GAP = 34;
  var CLIPPED = /(…|\.\.\.)$/;

  // Stored titles are clipped with an ellipsis at 28 characters, which reads
  // as broken on a feed; the film's closing line stands in for a clipped one.
  function feedHeadline(spec, meta) {
    var title = String(spec.title || "").trim();
    if (title && !CLIPPED.test(title)) return title;
    var outro = String(spec.outro || "").trim();
    if (outro && !CLIPPED.test(outro)) return outro;
    return title.replace(CLIPPED, "").trim() || String(meta.repo || "");
  }

  function setupFeedHead(top) {
    var meta = window.META || {};
    var head = el("div", "feed-head", document.getElementById("root"));
    head.style.top = top + "px";
    var tag = el("div", "feed-tag", head);
    el("span", "feed-glyph", tag).innerHTML = glyph();
    el("span", "", tag, "gitdiagram.com/" + (meta.owner || "") + "/" + (meta.repo || ""));
    var line = el("div", "feed-headline", head);
    line.style.height = FEED_HEADLINE_H + "px";
    line.innerHTML = window.ShotKit.accentHtml(feedHeadline(window.SPEC || {}, meta));
    return line;
  }

  // Sized once the fonts are in (the engine waits for them before it
  // builds): the largest size at which the whole headline fits its box.
  function fitFeedHeadline(line) {
    var kit = window.ShotKit;
    var text = (line.textContent || "").trim();
    var size = kit.fitSize(
      text,
      function (s) {
        return "640 " + s + 'px "Archivo Display"';
      },
      REEL_W - 2 * 48,
      FEED_HEADLINE_H,
      1.04,
      96,
      52,
    );
    line.style.fontSize = size + "px";
    while (size > 40 && (line.scrollHeight > FEED_HEADLINE_H + 1 || line.scrollWidth > line.clientWidth + 1)) {
      size -= 2;
      line.style.fontSize = size + "px";
    }
  }

  function setupReel(options) {
    var root = document.documentElement;
    root.classList.add("reel");
    var inFrame = window.parent !== window;
    var h = inFrame
      ? Math.round((REEL_W * window.innerHeight) / Math.max(1, window.innerWidth))
      : Number(options.height) || 1920;
    h = Math.max(1500, Math.min(2800, h));
    reel = { w: REEL_W, h: h };
    root.style.setProperty("--cw", REEL_W + "px");
    root.style.setProperty("--ch", h + "px");
    if (window.__fit) window.__fit();
    var scale = inFrame ? Math.min(window.innerWidth / REEL_W, window.innerHeight / h) : 1;
    var insets = options.insets || {};
    var edge = function (name) {
      return Math.max(0, Number(insets[name]) || 0) / scale;
    };
    var top = edge("top");
    var bottom = edge("bottom");
    var right = edge("right");
    root.style.setProperty("--cap-bottom", Math.round(bottom + CAPTION_GAP) + "px");
    root.style.setProperty("--cap-right", Math.round(Math.max(56, right + 20)) + "px");
    var L = 48;
    var R = REEL_W - 48;
    var TOP = top + 40;
    if (options.feed) {
      reel.headline = setupFeedHead(top);
      TOP = top + FEED_TAG + FEED_TAG_GAP + FEED_HEADLINE_H + FEED_HEAD_GAP;
    }
    var BOT = Math.max(TOP + 700, h - bottom - CAPTION_GAP - CAPTION_ROOM - 30);
    var kit = window.ShotKit;
    // The engine opens a feed cut already built and closes it sooner.
    kit.feed = Boolean(options.feed);
    kit.frame = {
      w: REEL_W,
      h: h,
      L: L,
      R: R,
      TOP: TOP,
      BOT: BOT,
      fx: (L + R) / 2,
      fy: (TOP + BOT) / 2,
      fw: (R - L) * 0.92,
      fh: (BOT - TOP) * 0.8,
      view: { x0: 0, y0: TOP - 30, x1: REEL_W, y1: BOT + 30 },
      minScale: 0.45,
    };
    window.SPEC = kit.reflow(window.SPEC, { x: L / kit.U, y: TOP / kit.U, w: (R - L) / kit.U, h: (BOT - TOP) / kit.U });
  }

  // ---------- poster: a still with a play button, for link previews ----------
  function showPoster() {
    var overlay = el("div", "poster", document.getElementById("root"));
    var tag = el("div", "poster-tag", overlay);
    var button = el("div", "poster-play", tag);
    // The triangle's centroid, not its box, sits on the key's centre.
    button.innerHTML = '<svg viewBox="0 0 24 24" width="46" height="46"><path d="M8.4 5.5v13l11-6.5z" fill="#12081d" stroke="#12081d" stroke-width="1.6" stroke-linejoin="round"/></svg>';
    el("span", "", tag, "Watch the one-minute video");
  }

  // ---------- live player: scale the stage to the frame ----------
  // Offline renders open the stage at 1920×1080 on its own; the player frames
  // it at whatever size the page shows it. WebKit gives every GPU layer a
  // full-size 1920×1080 buffer whatever the scale, so the stage keeps to 2D
  // transforms and paints into one frame-sized surface instead: 3D ones cost
  // an iPhone over half a gigabyte, and zooming the page crashed the tab.
  function fitToFrame() {
    if (window.parent === window) return;
    var root = document.documentElement;
    root.classList.add("fit");
    gsap.config({ force3D: false });
    // A reel keeps the canvas it was laid out on and fits it whole, centred.
    var fit = function () {
      if (!reel) {
        root.style.setProperty("--fit", String(window.innerWidth / 1920));
        return;
      }
      var k = Math.min(window.innerWidth / reel.w, window.innerHeight / reel.h);
      root.style.setProperty("--fit", String(k));
      root.style.setProperty("--fit-x", (window.innerWidth - reel.w * k) / 2 + "px");
      root.style.setProperty("--fit-y", (window.innerHeight - reel.h * k) / 2 + "px");
    };
    window.__fit = fit;
    fit();
    window.addEventListener("resize", fit);
  }

  // A resting seek (the poster, the player before it plays) shows the frame
  // as a picture: no caption (nothing is being said yet), no progress line.
  function seek(time, resting) {
    var t = Math.max(0, Math.min(Number(time) || 0, timeline.duration()));
    timeline.seek(t);
    updateCaptions(t);
    document.documentElement.classList.toggle("resting", resting === true);
    if (resting === true && captions) showCaptions(false);
  }

  // When a tween starts on the film's clock (tweens may sit in nested timelines).
  function startOf(tween) {
    var t = tween.startTime();
    for (var p = tween.parent; p && p !== timeline; p = p.parent) t = p.startTime() + t / (p.timeScale() || 1);
    return t;
  }

  // The film's resting moment: the poster, the gallery still and the player
  // before it plays all show it. Late in the opening scene, so most of it is
  // on screen, and at an instant when nothing is moving: a value caught
  // mid-swap or a card mid-entrance reads as broken in a still. Ambient
  // motion that never settles (the slow drift, the glow, the progress
  // hairline: anything over a few seconds) does not count, and neither does
  // the camera: a frame caught as it reframes is still a whole picture.
  var SETTLE_MAX = 3;
  // How many of the opening scene's parts stand half faded at the current
  // time (dimmed, struck out): a still that shows them reads as a frame
  // caught mid-change. Gone parts (fully faded) do not count.
  function fadedParts() {
    var scene = document.querySelector("#scenes section.scene");
    if (!scene) return 0;
    var count = 0;
    Array.prototype.forEach.call(scene.querySelectorAll(".shot"), function (el) {
      var o = 1;
      for (var n = el; n && n !== scene; n = n.parentElement) o *= Number(getComputedStyle(n).opacity);
      if (o > 0.05 && o < 0.9) count++;
    });
    return count;
  }
  function restTime() {
    var timed = window.TIMING.beats || [];
    var plan = (window.SPEC && window.SPEC.beats) || [];
    var last = 0;
    while (plan[0] && plan[last + 1] && plan[last + 1].scene === plan[0].scene && timed[last + 1]) last++;
    var end = Math.max(0, ((timed[last] && timed[last].end) || 3) - 0.2);
    // The pause before the next scene counts too, up to its exit: a part
    // restored on the scene's last word has settled by then.
    if (timed[last + 1]) end = Math.max(end, timed[last + 1].start - 0.22 - 0.4);
    var start = Math.min(end, ((timed[0] && timed[0].start) || 0) + 0.8);
    var moving = [];
    timeline.getChildren(true, true, false).forEach(function (tween) {
      var length = tween.totalDuration();
      if (!(length > 0) || length > SETTLE_MAX) return;
      var target = tween.targets()[0];
      if (target && target.hasAttribute && target.hasAttribute("data-camera")) return;
      var from = startOf(tween);
      if (from + length > start && from < end) moving.push([from, from + length]);
    });
    var still = function (t) {
      return moving.every(function (span) {
        return t <= span[0] || t >= span[1] + 0.03;
      });
    };
    // The latest still instant of each still stretch, latest first; the first
    // with nothing half faded wins, else the one with the fewest.
    var candidates = [];
    var inStill = false;
    for (var t = end; t >= start; t -= 1 / 30) {
      var ok = still(t);
      if (ok && !inStill) candidates.push(t);
      inStill = ok;
    }
    var best = null;
    var bestFaded = Infinity;
    for (var k = 0; k < candidates.length && bestFaded > 0; k++) {
      timeline.seek(candidates[k]);
      var faded = fadedParts();
      if (faded < bestFaded) {
        best = candidates[k];
        bestFaded = faded;
      }
    }
    timeline.seek(0);
    return Math.round((best == null ? end : best) * 1000) / 1000;
  }

  function waitForTimeline(options) {
    if (failed) return;
    var built = window.__timelines.main;
    if (!built) {
      setTimeout(function () {
        waitForTimeline(options);
      }, 30);
      return;
    }
    timeline = built;
    var captionHost = options.layout === "vertical" ? setupVertical() : document.getElementById("root");
    setupCaptions(captionHost);
    if (reel && reel.headline) fitFeedHeadline(reel.headline);
    captions.on = captionsWanted === null ? options.captions : captionsWanted;
    if (options.poster) showPoster();
    seek(0);
    // Posters and MP4 segments are captured right after "ready": every
    // picture must be decoded by then, or it bakes in as an empty card.
    whenImagesReady(function () {
      // The renderer seeks directly, frame by frame, without a message round trip.
      window.__renderSeek = seek;
      post({ type: "ready", duration: timeline.duration(), sfx: window.__SFX || [], rest: restTime() });
    });
  }

  // A picture that cannot load (or takes too long) is not worth failing the
  // film for: after this long the stage is ready with whatever has arrived.
  var IMAGE_WAIT_MS = 5000;

  function whenImagesReady(done) {
    var images = Array.prototype.slice.call(document.querySelectorAll("#scenes img"));
    var settled = false;
    var timer = null;
    function finish() {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      done();
    }
    if (!images.length) return finish();
    timer = setTimeout(finish, IMAGE_WAIT_MS);
    Promise.all(
      images.map(function (img) {
        // decode() waits for the load too; a broken picture only rejects.
        return (typeof img.decode === "function" ? img.decode() : Promise.resolve()).catch(function () {});
      }),
    ).then(finish);
  }

  window.addEventListener("message", function (event) {
    if (event.origin !== window.location.origin || event.source !== window.parent) return;
    var message = event.data || {};
    if (message.type === "load" && !window.SPEC) {
      window.SPEC = message.spec;
      window.META = message.meta;
      window.TIMING = message.timing;
      // A reel re-lays the plan for its tall canvas before the engine builds it.
      if (message.layout === "reel") {
        try {
          // A feed cut is only ever rendered offline, never shown in a page.
          setupReel({ insets: message.insets, height: message.height, feed: message.feed === true && window.parent === window });
        } catch (error) {
          fail(error && error.message ? error.message : error);
          return;
        }
      }
      var engine = document.createElement("script");
      engine.src = "shots.js?v=" + encodeURIComponent(version);
      engine.onerror = function () {
        fail("The scene engine failed to load.");
      };
      document.body.appendChild(engine);
      // Offline renders (MP4s, posters) run in software on machines without a
      // GPU: skip the full-frame noise layer, which would re-blend every frame
      // and is invisible after video compression anyway.
      if (message.render) document.documentElement.classList.add("render");
      waitForTimeline({
        captions: Boolean(message.captions),
        layout: message.layout === "vertical" ? "vertical" : "landscape",
        poster: Boolean(message.poster),
      });
    } else if (message.type === "seek" && timeline) {
      seek(message.time, message.rest === true);
    } else if (message.type === "captions") {
      captionsWanted = Boolean(message.on);
      if (!captions) return;
      captions.on = captionsWanted;
      if (timeline) updateCaptions(timeline.time());
    }
  });

  // Engines build inside a font-loading promise, so a bad plan surfaces as a
  // rejected promise, not an error event; report both.
  window.addEventListener("error", function (event) {
    fail(event.message);
  });
  window.addEventListener("unhandledrejection", function (event) {
    var reason = event.reason;
    fail(reason && reason.message ? reason.message : reason);
  });

  fitToFrame();
  post({ type: "stage-ready" });
})();
