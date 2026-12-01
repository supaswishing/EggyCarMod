(function () {
  "use strict";
  if (window.EggyMods) return;

  var INF_TIME = 1000000;
  var PITCH = 1.06;
  var rt = null;
  var ready = false;
  var speedFactor = 1;
  var pendingScore = null;
  var holder = null;
  var origTrigger = null;
  var postCollide = null;
  var lastTry = { MAGNET: 0, FREEZE: 0 };
  var state = { invincible: false, infMagnet: false, infFreeze: false };

  var T = { egg: "t5", car: "t3", tyre: "t4", track: "t6", bar: "t42", pickup: "t25", bestText: "t40" };

  function safe(label, fn) {
    try { return fn(); } catch (err) { console.error("[mod menu] " + label + ":", err); }
  }

  function installAudioPitch() {
    var AC = window.AudioContext || window.webkitAudioContext;
    if (AC && AC.prototype.createBufferSource && !AC.prototype.__emPitch) {
      var origCreate = AC.prototype.createBufferSource;
      AC.prototype.createBufferSource = function () {
        var src = origCreate.apply(this, arguments);
        var real = src.playbackRate;
        var proxy = {
          get value() { return real.value / PITCH; },
          set value(v) { real.value = v * PITCH; },
          setValueAtTime: function (v, t) { return real.setValueAtTime(v * PITCH, t); },
          linearRampToValueAtTime: function (v, t) { return real.linearRampToValueAtTime(v * PITCH, t); },
          exponentialRampToValueAtTime: function (v, t) { return real.exponentialRampToValueAtTime(v * PITCH, t); },
          cancelScheduledValues: function (t) { return real.cancelScheduledValues(t); }
        };
        try {
          Object.defineProperty(src, "playbackRate", { get: function () { return proxy; }, configurable: true });
          real.value = PITCH;
        } catch (err) {}
        return src;
      };
      AC.prototype.__emPitch = true;
    }
    if (window.HTMLMediaElement && !HTMLMediaElement.prototype.__emPitch) {
      var desc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "playbackRate");
      if (desc && desc.get && desc.set) {
        var ensure = function (node) {
          if (node.__emRate) return;
          node.__emRate = true;
          try {
            node.preservesPitch = false;
            node.mozPreservesPitch = false;
            node.webkitPreservesPitch = false;
          } catch (err) {}
          desc.set.call(node, desc.get.call(node) * PITCH);
        };
        Object.defineProperty(HTMLMediaElement.prototype, "playbackRate", {
          configurable: true,
          enumerable: desc.enumerable,
          get: function () { return desc.get.call(this) / PITCH; },
          set: function (v) { ensure(this); desc.set.call(this, v * PITCH); }
        });
        var origPlay = HTMLMediaElement.prototype.play;
        HTMLMediaElement.prototype.play = function () {
          ensure(this);
          return origPlay.apply(this, arguments);
        };
        HTMLMediaElement.prototype.__emPitch = true;
      }
    }
  }

  function findGlobal(name) {
    var arr = rt && rt.all_global_vars;
    if (!arr) return null;
    for (var i = 0; i < arr.length; i++) {
      if (arr[i] && arr[i].name === name) return arr[i];
    }
    return null;
  }
  function getVar(name) { var v = findGlobal(name); return v ? v.data : undefined; }

  function list(typeName) {
    var t = rt && rt.types && rt.types[typeName];
    return (t && t.instances) ? t.instances : [];
  }

  function call(name, params) {
    if (!ready) return false;
    return safe("call " + name, function () {
      window.c2_callFunction(name, params || []);
      return true;
    }) || false;
  }

  function inRun() {
    return ready && list(T.egg).length > 0 && list(T.car).length > 0;
  }

  function physicsOf(inst) {
    var arr = inst && inst.behavior_insts;
    if (!arr) return null;
    for (var i = 0; i < arr.length; i++) {
      if (arr[i] && arr[i].body) return arr[i];
    }
    return null;
  }

  function normAngle(a) {
    while (a > Math.PI) a -= 2 * Math.PI;
    while (a < -Math.PI) a += 2 * Math.PI;
    return a;
  }

  var statusEl, statusTimer;
  function setStatus(msg) {
    if (!statusEl) return;
    statusEl.textContent = msg;
    clearTimeout(statusTimer);
    statusTimer = setTimeout(function () { statusEl.textContent = ""; }, 4000);
  }

  function installTriggerHook() {
    postCollide = window.cr && cr.behaviors && cr.behaviors.rojoChipmunkBeta &&
      cr.behaviors.rojoChipmunkBeta.prototype.cnds.onPostCollide;
    origTrigger = rt.trigger;
    rt.trigger = function (method) {
      if (state.invincible && postCollide && method === postCollide) return false;
      return origTrigger.apply(this, arguments);
    };
  }

  function installCameraHook() {
    var proto = Object.getPrototypeOf(rt.running_layout);
    if (!proto || proto.__emCam || !proto.scrollToX || !proto.scrollToY) return;
    var origX = proto.scrollToX, origY = proto.scrollToY;
    proto.scrollToX = function (x) {
      if (state.invincible && this === rt.running_layout) {
        var c = list(T.car)[0];
        if (c) {
          var k = (getVar("cameraLerp") || 3) * rt.dt;
          x = this.scrollX + (c.x - this.scrollX) * k;
        }
      }
      return origX.call(this, x);
    };
    proto.scrollToY = function (y) {
      if (state.invincible && this === rt.running_layout) {
        var c = list(T.car)[0];
        if (c) {
          var k = (getVar("cameraLerp") || 3) * rt.dt;
          var top = (getVar("TRACK_POS_Y") || 1440) - (getVar("CANVAS_MID_Y") || 0);
          var target = Math.min(Math.max(c.y + (getVar("cameraOY") || 0), 0), top);
          y = this.scrollY + (target - this.scrollY) * k;
        }
      }
      return origY.call(this, y);
    };
    proto.__emCam = true;
  }

  function findBars(type) {
    return list(T.bar).filter(function (b) {
      var v = b.instance_vars;
      return v && v[8] === type && v[7];
    });
  }

  function startPower(type) {
    var eggs = list(T.egg), cars = list(T.car);
    if (!eggs.length || !cars.length) return false;
    var live = findBars(type);
    if (live.length) {
      live.forEach(function (b) { b.instance_vars[2] = INF_TIME; });
      return true;
    }
    var before = list(T.pickup).slice();
    call("Spawn_aPowerUp", [eggs[0].x, eggs[0].y - 100000, type]);
    var now = list(T.pickup), pu = null;
    for (var i = now.length - 1; i >= 0; i--) {
      if (before.indexOf(now[i]) < 0 && now[i].instance_vars[3] === type) { pu = now[i]; break; }
    }
    if (!pu) return false;
    pu.instance_vars[5] = INF_TIME;
    call("Pick_aPowerUp", [pu.uid]);
    return findBars(type).length > 0;
  }

  function stopPower(type) {
    findBars(type).forEach(function (b) {
      call("On_PowerBar_Finished", [b.uid]);
    });
  }

  function maintainPower(type, on) {
    if (!on) return;
    var live = findBars(type);
    if (live.length) {
      live.forEach(function (b) {
        if (b.instance_vars[2] < INF_TIME / 2) b.instance_vars[2] = INF_TIME;
      });
      return;
    }
    var now = Date.now();
    if (now - lastTry[type] < 1200) return;
    lastTry[type] = now;
    startPower(type);
  }

  function setCoins(n) {
    if (!ready) return false;
    return call("Update_Coins", [n]);
  }

  function pixelsFor(n) {
    var spp = getVar("SCORE_PER_PIXEL") || 0.02;
    return Math.round(n / spp) + 1;
  }

  function applyScore(n) {
    var px = pixelsFor(n);
    list(T.egg).forEach(function (e) { e.instance_vars[2] = e.x - px; });
  }

  function setScore(n) {
    if (!ready) return false;
    if (list(T.egg).length) {
      applyScore(n);
      pendingScore = null;
      setStatus("score set to " + n + "m");
    } else {
      pendingScore = n;
      setStatus("score " + n + "m will apply when an egg appears");
    }
    return true;
  }

  function setBest(n) {
    if (!ready) return false;
    call("Update_BestDistance", [pixelsFor(n)]);
    list(T.bestText).forEach(function (t) { t.text = n + "m"; t.text_changed = true; });
    rt.redraw = true;
    setStatus("best set to " + n + "m");
    return true;
  }

  function trackHolder() {
    var eggs = list(T.egg), cars = list(T.car);
    if (eggs.length !== 1 || cars.length !== 1) return;
    var e = eggs[0], c = cars[0];
    var dx = e.x - c.x, dy = e.y - c.y;
    if (Math.sqrt(dx * dx + dy * dy) > 250) return;
    var cs = Math.cos(-c.angle), sn = Math.sin(-c.angle);
    var lx = dx * cs - dy * sn, ly = dx * sn + dy * cs;
    if (!holder) holder = { x: lx, y: ly };
    else {
      holder.x += (lx - holder.x) * 0.2;
      holder.y += (ly - holder.y) * 0.2;
    }
  }

  function spawnEgg() {
    if (!ready) return false;
    var cars = list(T.car);
    if (!cars.length) { setStatus("start a run first"); return false; }
    var car = cars[0];
    var before = list(T.egg).slice();
    var base = before[0];
    if (!call("Spawn_aEgg")) return false;
    var carPhys = physicsOf(car);
    list(T.egg).forEach(function (e) {
      if (before.indexOf(e) >= 0) return;
      if (holder) {
        var cs = Math.cos(car.angle), sn = Math.sin(car.angle);
        e.x = car.x + holder.x * cs - holder.y * sn;
        e.y = car.y + holder.x * sn + holder.y * cs;
        e.angle = car.angle;
      }
      if (base) e.instance_vars[2] = base.instance_vars[2];
      e.set_bbox_changed();
      var ep = physicsOf(e);
      if (ep && carPhys && ep.body.setVel && carPhys.body.getVel) {
        ep.body.setVel(carPhys.body.getVel());
      }
    });
    return true;
  }

  function zeroMotion(inst) {
    var p = physicsOf(inst);
    if (!p) return;
    var zero = window.cp && cp.v ? cp.v(0, 0) : { x: 0, y: 0 };
    if (p.body.setVel) p.body.setVel(zero);
    if (p.body.setAngVel) p.body.setAngVel(0);
    if (p.body.activate) p.body.activate();
  }

  function unflipCar() {
    if (!ready) return false;
    var cars = list(T.car);
    if (!cars.length) { setStatus("no car found"); return false; }
    var car = cars[0];
    var a = normAngle(car.angle);
    if (Math.cos(a) > 0) { setStatus("car is already upright"); return false; }
    var delta = -a, cx = car.x, cy = car.y, lift = 150;
    var cs = Math.cos(delta), sn = Math.sin(delta);
    var parts = [car].concat(list(T.tyre));
    list(T.egg).forEach(function (e) {
      var dx = e.x - cx, dy = e.y - cy;
      if (Math.sqrt(dx * dx + dy * dy) < 400) parts.push(e);
    });
    parts.forEach(function (inst) {
      var dx = inst.x - cx, dy = inst.y - cy;
      inst.x = cx + dx * cs - dy * sn;
      inst.y = cy + dx * sn + dy * cs - lift;
      inst.angle = normAngle(inst.angle + delta);
      inst.set_bbox_changed();
      zeroMotion(inst);
    });
    setStatus("car flipped upright");
    return true;
  }

  function endRun() {
    if (!ready) return false;
    var eggs = list(T.egg);
    if (!eggs.length) { setStatus("no egg to break"); return false; }
    var egg = eggs[0];
    var phys = physicsOf(egg);
    var tracks = list(T.track);
    if (!phys || !tracks.length || !postCollide) { setStatus("couldn't end run"); return false; }
    var track = tracks[0], best = Infinity;
    tracks.forEach(function (t) {
      var d = Math.abs(t.x - egg.x);
      if (d < best) { best = d; track = t; }
    });
    var arbiter = {
      swappedColl: false,
      getB: function () { return { body: { c2obj: { inst: track } } }; },
      totalKE: function () { return 0; },
      contacts: []
    };
    phys.Arbiter = arbiter;
    phys.swapped = false;
    var ran = safe("end run", function () { return origTrigger.call(rt, postCollide, egg); });
    phys.Arbiter = null;
    setStatus(ran ? "run ended" : "run already over");
    return !!ran;
  }

  function setSpeed(factor) { speedFactor = factor; }

  function applySpeed() {
    if (!ready) return;
    list(T.tyre).forEach(function (t) {
      var v = t.instance_vars, cur = v[1];
      if (t.__emApplied === undefined || cur !== t.__emApplied) t.__emBase = cur;
      var want = t.__emBase * speedFactor;
      if (cur !== want) v[1] = want;
      t.__emApplied = want;
    });
    list(T.car).forEach(function (c) {
      var v = c.instance_vars, cur = v[9];
      if (c.__emApplied === undefined || cur !== c.__emApplied) c.__emBase = cur;
      var want = speedFactor > 0 ? c.__emBase / speedFactor : c.__emBase;
      if (cur !== want) v[9] = want;
      c.__emApplied = want;
    });
  }

  function tryInit() {
    var r = window.cr_getC2Runtime && window.cr_getC2Runtime();
    if (!r || !r.all_global_vars || !r.running_layout || !r.types) return false;
    if (typeof window.c2_callFunction !== "function") return false;
    rt = r;
    if (!findGlobal("myCoins") || !rt.types[T.egg]) return false;
    installTriggerHook();
    safe("camera", installCameraHook);
    ready = true;
    return true;
  }

  function slowTick() {
    if (!ready) return;
    trackHolder();
    if (pendingScore !== null && list(T.egg).length) {
      applyScore(pendingScore);
      pendingScore = null;
    }
    maintainPower("MAGNET", state.infMagnet);
    maintainPower("FREEZE", state.infFreeze);
  }

  function debug() {
    var info = {
      ready: ready, inRun: inRun(), state: state, speedFactor: speedFactor, pendingScore: pendingScore, holder: holder,
      gameSequence: getVar("gameSequence"), SEQ_GP: getVar("SEQ_GP"), GAME_START: getVar("GAME_START"),
      myScore: getVar("myScore"), myBestDistance: getVar("myBestDistance"), SCORE_PER_PIXEL: getVar("SCORE_PER_PIXEL"),
      hasC2CallFunction: typeof window.c2_callFunction
    };
    console.log(info);
    [["eggs", T.egg], ["cars", T.car], ["tyres", T.tyre], ["bars", T.bar], ["pickups", T.pickup], ["bestText", T.bestText]].forEach(function (p) {
      console.log(p[0] + ":", list(p[1]).map(function (i) {
        return { uid: i.uid, x: Math.round(i.x), y: Math.round(i.y), angle: i.angle, text: i.text, vars: i.instance_vars && i.instance_vars.slice() };
      }));
    });
    return info;
  }

  var CSS = [
    "#em-panel{position:fixed;top:12px;right:12px;width:230px;z-index:2147483647;",
    "font:13px/1.35 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#fff;",
    "background:#000;border:1px solid #fff;border-radius:8px;",
    "user-select:none;-webkit-user-select:none;text-transform:lowercase;box-sizing:border-box}",
    "#em-panel *{text-transform:lowercase;box-sizing:border-box;box-shadow:none;text-shadow:none}",
    "#em-panel .em-head{display:flex;align-items:center;justify-content:space-between;padding:8px 8px 8px 12px;",
    "cursor:move;border-bottom:1px solid #fff;font-weight:700}",
    "#em-panel .em-min{width:24px;height:24px;border:1px solid #fff;border-radius:6px;background:#000;",
    "color:#fff;font-size:16px;line-height:20px;cursor:pointer;padding:0}",
    "#em-panel .em-body{padding:8px 12px 12px;max-height:75vh;overflow:auto}",
    "#em-panel.em-collapsed .em-body{display:none}",
    "#em-panel label{display:flex;align-items:center;gap:8px;padding:3px 0;cursor:pointer}",
    "#em-panel input[type=checkbox]{width:15px;height:15px;accent-color:#fff;margin:0}",
    "#em-panel .em-row{display:flex;gap:6px;margin:6px 0;align-items:center}",
    "#em-panel .em-lab{margin-top:8px;font-size:12px;opacity:.85}",
    "#em-panel input[type=number]{flex:1;min-width:0;width:0;padding:5px 7px;border-radius:6px;border:1px solid #fff;",
    "background:#000;color:#fff;font:inherit;outline:none;-moz-appearance:textfield;appearance:textfield}",
    "#em-panel input[type=number]::-webkit-inner-spin-button,#em-panel input[type=number]::-webkit-outer-spin-button{",
    "-webkit-appearance:none;margin:0}",
    "#em-panel input[type=range]{flex:1;accent-color:#fff}",
    "#em-panel .em-val{width:44px;text-align:right;font-size:12px}",
    "#em-panel .em-status{min-height:16px;font-size:12px;opacity:.85;margin-top:4px}",
    "#em-panel button.em-btn{padding:5px 9px;border:1px solid #fff;border-radius:6px;background:#000;",
    "color:#fff;font:inherit;cursor:pointer;white-space:nowrap}",
    "#em-panel button.em-btn:hover{background:#fff;color:#000}"
  ].join("");

  var panel, minBtn;

  function el(tag, attrs, text) {
    var n = document.createElement(tag);
    if (attrs) for (var k in attrs) n.setAttribute(k, attrs[k]);
    if (text != null) n.textContent = text;
    return n;
  }

  function addToggle(parent, key, label, onChange) {
    var lab = el("label");
    var cb = el("input", { type: "checkbox" });
    cb.addEventListener("change", function () {
      if (!ready) { cb.checked = false; return; }
      state[key] = cb.checked;
      onChange(cb.checked);
    });
    lab.appendChild(cb);
    lab.appendChild(document.createTextNode(label));
    parent.appendChild(lab);
    return cb;
  }

  function addButton(parent, label, onClick) {
    var b = el("button", { type: "button", "class": "em-btn" }, label);
    b.addEventListener("click", onClick);
    parent.appendChild(b);
    return b;
  }

  function addNumberSetter(parent, name, onApply) {
    var row = el("div", { "class": "em-row" });
    var input = el("input", { type: "number", min: "0", step: "1", placeholder: name });
    row.appendChild(input);
    addButton(row, "set " + name, function () {
      var n = Math.floor(Number(input.value));
      if (input.value === "" || !isFinite(n) || n < 0) return;
      onApply(n);
    });
    parent.appendChild(row);
  }

  function addSpeedSlider(parent) {
    parent.appendChild(el("div", { "class": "em-lab" }, "car speed"));
    var row = el("div", { "class": "em-row" });
    var input = el("input", { type: "range", min: "0", max: "500", step: "5", value: "100" });
    var val = el("span", { "class": "em-val" }, "100%");
    input.addEventListener("input", function () {
      var pct = Number(input.value);
      val.textContent = pct + "%";
      setSpeed(pct / 100);
    });
    row.appendChild(input);
    row.appendChild(val);
    parent.appendChild(row);
  }

  function stopInputLeak(node) {
    ["keydown", "keyup", "keypress", "pointerdown", "mousedown", "touchstart", "wheel"].forEach(function (type) {
      node.addEventListener(type, function (e) { e.stopPropagation(); }, false);
    });
  }

  function makeDraggable(node, handle) {
    var dragging = false, dx = 0, dy = 0;
    handle.addEventListener("pointerdown", function (e) {
      if (e.target === minBtn) return;
      dragging = true;
      var r = node.getBoundingClientRect();
      dx = e.clientX - r.left;
      dy = e.clientY - r.top;
      node.style.right = "auto";
      node.style.left = r.left + "px";
      node.style.top = r.top + "px";
      if (handle.setPointerCapture) handle.setPointerCapture(e.pointerId);
      e.preventDefault();
    });
    handle.addEventListener("pointermove", function (e) {
      if (!dragging) return;
      node.style.left = Math.min(Math.max(0, e.clientX - dx), window.innerWidth - 60) + "px";
      node.style.top = Math.min(Math.max(0, e.clientY - dy), window.innerHeight - 40) + "px";
    });
    var stop = function () { dragging = false; };
    handle.addEventListener("pointerup", stop);
    handle.addEventListener("pointercancel", stop);
  }

  function buildPanel() {
    var style = el("style");
    style.textContent = CSS;
    document.head.appendChild(style);

    panel = el("div", { id: "em-panel" });
    stopInputLeak(panel);

    var head = el("div", { "class": "em-head" });
    head.appendChild(el("span", null, "mod menu"));
    minBtn = el("button", { type: "button", "class": "em-min", title: "minimize" }, "–");
    head.appendChild(minBtn);
    panel.appendChild(head);

    var body = el("div", { "class": "em-body" });

    var invCb = addToggle(body, "invincible", "invincible egg", function () {});
    var magCb = addToggle(body, "infMagnet", "infinite magnet", function (on) {
      if (on) {
        lastTry.MAGNET = 0;
        if (!startPower("MAGNET")) setStatus("couldn't start magnet yet, retrying");
      } else stopPower("MAGNET");
    });
    var frzCb = addToggle(body, "infFreeze", "infinite freeze egg", function (on) {
      if (on) {
        lastTry.FREEZE = 0;
        if (!startPower("FREEZE")) setStatus("couldn't start freeze yet, retrying");
      } else stopPower("FREEZE");
    });

    var btnRow = el("div", { "class": "em-row" });
    addButton(btnRow, "spawn extra egg", function () { spawnEgg(); });
    body.appendChild(btnRow);

    var btnRow2 = el("div", { "class": "em-row" });
    addButton(btnRow2, "unflip car", function () { unflipCar(); });
    addButton(btnRow2, "end run", function () { endRun(); });
    body.appendChild(btnRow2);

    addSpeedSlider(body);

    addNumberSetter(body, "coins", setCoins);
    addNumberSetter(body, "score", setScore);
    addNumberSetter(body, "best", setBest);

    statusEl = el("div", { "class": "em-status" });
    body.appendChild(statusEl);

    panel.appendChild(body);
    document.body.appendChild(panel);

    minBtn.addEventListener("click", function () {
      var collapsed = panel.classList.toggle("em-collapsed");
      minBtn.textContent = collapsed ? "+" : "–";
      minBtn.title = collapsed ? "maximize" : "minimize";
    });

    makeDraggable(panel, head);

    (function frame() {
      safe("speed", applySpeed);
      requestAnimationFrame(frame);
    })();

    setInterval(function () {
      safe("init", function () {
        if (!ready) tryInit();
      });
      invCb.checked = state.invincible;
      magCb.checked = state.infMagnet;
      frzCb.checked = state.infFreeze;
      safe("slow", slowTick);
    }, 200);
  }

  window.EggyMods = {
    state: state,
    setCoins: setCoins,
    setScore: setScore,
    setBest: setBest,
    setSpeed: setSpeed,
    spawnEgg: spawnEgg,
    unflipCar: unflipCar,
    endRun: endRun,
    debug: debug
  };

  function start() { safe("build", buildPanel); }

  safe("audio", installAudioPitch);

  if (document.body) {
    start();
  } else {
    document.addEventListener("DOMContentLoaded", start);
  }
})();
(function () {
  "use strict";

  if (window.EggyMapMods) return;
  window.EggyMapMods = true;

  var flat = false;
  var timer = null;

  function runtime() {
    return window.cr_getC2Runtime && window.cr_getC2Runtime();
  }

  function tracks() {
    var g = runtime();
    return g && g.types && g.types.t6 ? g.types.t6.instances : [];
  }

  function mapArray() {
    var g = runtime();
    return g && g.types && g.types.t21 && g.types.t21.instances
      ? g.types.t21.instances[0]
      : null;
  }

  function randomFrame() {
    return 1 + Math.floor(Math.random() * 17);
  }

  function regenerateMap() {
    var g = runtime();
    var arr = mapArray();

    if (!g || !arr || !arr.arr) return;

    for (var i = 1; i < arr.arr.length; i++) {
      arr.arr[i][0][0] = randomFrame();
(function () {
"use strict";
if (window.EggyMods) return;

var INF_TIME = 1000000;
var PITCH = 1.06;
var rt = null;
var ready = false;
var speedFactor = 1;
var pendingScore = null;
var holder = null;
var origTrigger = null;
var postCollide = null;
var lastTry = { MAGNET: 0, FREEZE: 0 };
var flatY = null;
var state = { invincible: false, infMagnet: false, infFreeze: false, flat: false };

var T = { egg: "t5", car: "t3", tyre: "t4", track: "t6", bar: "t42", pickup: "t25", bestText: "t40" };

function safe(label, fn) {
try { return fn(); } catch (err) { console.error("[mod menu] " + label + ":", err); }
}

function installAudioPitch() {
var AC = window.AudioContext || window.webkitAudioContext;
if (AC && AC.prototype.createBufferSource && !AC.prototype.__emPitch) {
var origCreate = AC.prototype.createBufferSource;
AC.prototype.createBufferSource = function () {
var src = origCreate.apply(this, arguments);
var real = src.playbackRate;
var proxy = {
get value() { return real.value / PITCH; },
set value(v) { real.value = v * PITCH; },
setValueAtTime: function (v, t) { return real.setValueAtTime(v * PITCH, t); },
linearRampToValueAtTime: function (v, t) { return real.linearRampToValueAtTime(v * PITCH, t); },
exponentialRampToValueAtTime: function (v, t) { return real.exponentialRampToValueAtTime(v * PITCH, t); },
cancelScheduledValues: function (t) { return real.cancelScheduledValues(t); }
};
try {
Object.defineProperty(src, "playbackRate", { get: function () { return proxy; }, configurable: true });
real.value = PITCH;
} catch (err) {}
return src;
};
AC.prototype.__emPitch = true;
}
if (window.HTMLMediaElement && !HTMLMediaElement.prototype.__emPitch) {
var desc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "playbackRate");
if (desc && desc.get && desc.set) {
var ensure = function (node) {
if (node.__emRate) return;
node.__emRate = true;
try {
node.preservesPitch = false;
node.mozPreservesPitch = false;
node.webkitPreservesPitch = false;
} catch (err) {}
desc.set.call(node, desc.get.call(node) * PITCH);
};
Object.defineProperty(HTMLMediaElement.prototype, "playbackRate", {
configurable: true,
enumerable: desc.enumerable,
get: function () { return desc.get.call(this) / PITCH; },
set: function (v) { ensure(this); desc.set.call(this, v * PITCH); }
});
var origPlay = HTMLMediaElement.prototype.play;
HTMLMediaElement.prototype.play = function () {
ensure(this);
return origPlay.apply(this, arguments);
};
HTMLMediaElement.prototype.__emPitch = true;
}
}
}

function findGlobal(name) {
var arr = rt && rt.all_global_vars;
if (!arr) return null;
for (var i = 0; i < arr.length; i++) {
if (arr[i] && arr[i].name === name) return arr[i];
}
return null;
}
function getVar(name) { var v = findGlobal(name); return v ? v.data : undefined; }

function list(typeName) {
var t = rt && rt.types && rt.types[typeName];
return (t && t.instances) ? t.instances : [];
}

function call(name, params) {
if (!ready) return false;
return safe("call " + name, function () {
window.c2_callFunction(name, params || []);
return true;
}) || false;
}

function inRun() {
return ready && list(T.egg).length > 0 && list(T.car).length > 0;
}

function physicsOf(inst) {
var arr = inst && inst.behavior_insts;
if (!arr) return null;
for (var i = 0; i < arr.length; i++) {
if (arr[i] && arr[i].body) return arr[i];
}
return null;
}

function normAngle(a) {
while (a > Math.PI) a -= 2 * Math.PI;
while (a < -Math.PI) a += 2 * Math.PI;
return a;
}

var statusEl, statusTimer;
function setStatus(msg) {
if (!statusEl) return;
statusEl.textContent = msg;
clearTimeout(statusTimer);
statusTimer = setTimeout(function () { statusEl.textContent = ""; }, 4000);
}

function installTriggerHook() {
postCollide = window.cr && cr.behaviors && cr.behaviors.rojoChipmunkBeta &&
cr.behaviors.rojoChipmunkBeta.prototype.cnds.onPostCollide;
origTrigger = rt.trigger;
rt.trigger = function (method) {
if (state.invincible && postCollide && method === postCollide) return false;
return origTrigger.apply(this, arguments);
};
}

function installCameraHook() {
var proto = Object.getPrototypeOf(rt.running_layout);
if (!proto || proto.__emCam || !proto.scrollToX || !proto.scrollToY) return;
var origX = proto.scrollToX, origY = proto.scrollToY;
proto.scrollToX = function (x) {
if (state.invincible && this === rt.running_layout) {
var c = list(T.car)[0];
if (c) {
var k = (getVar("cameraLerp") || 3) * rt.dt;
x = this.scrollX + (c.x - this.scrollX) * k;
}
}
return origX.call(this, x);
};
proto.scrollToY = function (y) {
if (state.invincible && this === rt.running_layout) {
var c = list(T.car)[0];
if (c) {
var k = (getVar("cameraLerp") || 3) * rt.dt;
var top = (getVar("TRACK_POS_Y") || 1440) - (getVar("CANVAS_MID_Y") || 0);
var target = Math.min(Math.max(c.y + (getVar("cameraOY") || 0), 0), top);
y = this.scrollY + (target - this.scrollY) * k;
}
}
return origY.call(this, y);
};
proto.__emCam = true;
}

function findBars(type) {
return list(T.bar).filter(function (b) {
var v = b.instance_vars;
return v && v[8] === type && v[7];
});
}

function startPower(type) {
var eggs = list(T.egg), cars = list(T.car);
if (!eggs.length || !cars.length) return false;
var live = findBars(type);
if (live.length) {
live.forEach(function (b) { b.instance_vars[2] = INF_TIME; });
return true;
}
var before = list(T.pickup).slice();
call("Spawn_aPowerUp", [eggs[0].x, eggs[0].y - 100000, type]);
var now = list(T.pickup), pu = null;
for (var i = now.length - 1; i >= 0; i--) {
if (before.indexOf(now[i]) < 0 && now[i].instance_vars[3] === type) { pu = now[i]; break; }
}
if (!pu) return false;
pu.instance_vars[5] = INF_TIME;
call("Pick_aPowerUp", [pu.uid]);
return findBars(type).length > 0;
}

function stopPower(type) {
findBars(type).forEach(function (b) {
call("On_PowerBar_Finished", [b.uid]);
});
}

function maintainPower(type, on) {
if (!on) return;
var live = findBars(type);
if (live.length) {
live.forEach(function (b) {
if (b.instance_vars[2] < INF_TIME / 2) b.instance_vars[2] = INF_TIME;
});
return;
}
var now = Date.now();
if (now - lastTry[type] < 1200) return;
lastTry[type] = now;
startPower(type);
}

function setCoins(n) {
if (!ready) return false;
return call("Update_Coins", [n]);
}

function pixelsFor(n) {
var spp = getVar("SCORE_PER_PIXEL") || 0.02;
return Math.round(n / spp) + 1;
}

function applyScore(n) {
var px = pixelsFor(n);
list(T.egg).forEach(function (e) { e.instance_vars[2] = e.x - px; });
}

function setScore(n) {
if (!ready) return false;
if (list(T.egg).length) {
applyScore(n);
pendingScore = null;
setStatus("score set to " + n + "m");
} else {
pendingScore = n;
setStatus("score " + n + "m will apply when an egg appears");
}
return true;
}

function setBest(n) {
if (!ready) return false;
call("Update_BestDistance", [pixelsFor(n)]);
list(T.bestText).forEach(function (t) { t.text = n + "m"; t.text_changed = true; });
rt.redraw = true;
setStatus("best set to " + n + "m");
return true;
}

function trackHolder() {
var eggs = list(T.egg), cars = list(T.car);
if (eggs.length !== 1 || cars.length !== 1) return;
var e = eggs[0], c = cars[0];
var dx = e.x - c.x, dy = e.y - c.y;
if (Math.sqrt(dx * dx + dy * dy) > 250) return;
var cs = Math.cos(-c.angle), sn = Math.sin(-c.angle);
var lx = dx * cs - dy * sn, ly = dx * sn + dy * cs;
if (!holder) holder = { x: lx, y: ly };
else {
holder.x += (lx - holder.x) * 0.2;
holder.y += (ly - holder.y) * 0.2;
}
}

function spawnEgg() {
if (!ready) return false;
var cars = list(T.car);
if (!cars.length) { setStatus("start a run first"); return false; }
var car = cars[0];
var before = list(T.egg).slice();
var base = before[0];
if (!call("Spawn_aEgg")) return false;
var carPhys = physicsOf(car);
list(T.egg).forEach(function (e) {
if (before.indexOf(e) >= 0) return;
if (holder) {
var cs = Math.cos(car.angle), sn = Math.sin(car.angle);
e.x = car.x + holder.x * cs - holder.y * sn;
e.y = car.y + holder.x * sn + holder.y * cs;
e.angle = car.angle;
}
if (base) e.instance_vars[2] = base.instance_vars[2];
e.set_bbox_changed();
var ep = physicsOf(e);
if (ep && carPhys && ep.body.setVel && carPhys.body.getVel) {
ep.body.setVel(carPhys.body.getVel());
}
});
return true;
}

function zeroMotion(inst) {
var p = physicsOf(inst);
if (!p) return;
var zero = window.cp && cp.v ? cp.v(0, 0) : { x: 0, y: 0 };
if (p.body.setVel) p.body.setVel(zero);
if (p.body.setAngVel) p.body.setAngVel(0);
if (p.body.activate) p.body.activate();
}

function unflipCar() {
if (!ready) return false;
var cars = list(T.car);
if (!cars.length) { setStatus("no car found"); return false; }
var car = cars[0];
var a = normAngle(car.angle);
if (Math.cos(a) > 0) { setStatus("car is already upright"); return false; }
var delta = -a, cx = car.x, cy = car.y, lift = 150;
var cs = Math.cos(delta), sn = Math.sin(delta);
var parts = [car].concat(list(T.tyre));
list(T.egg).forEach(function (e) {
var dx = e.x - cx, dy = e.y - cy;
if (Math.sqrt(dx * dx + dy * dy) < 400) parts.push(e);
});
parts.forEach(function (inst) {
var dx = inst.x - cx, dy = inst.y - cy;
inst.x = cx + dx * cs - dy * sn;
inst.y = cy + dx * sn + dy * cs - lift;
inst.angle = normAngle(inst.angle + delta);
inst.set_bbox_changed();
zeroMotion(inst);
});
setStatus("car flipped upright");
return true;
}

function endRun() {
if (!ready) return false;
var eggs = list(T.egg);
if (!eggs.length) { setStatus("no egg to break"); return false; }
var egg = eggs[0];
var phys = physicsOf(egg);
var tracks = list(T.track);
if (!phys || !tracks.length || !postCollide) { setStatus("couldn't end run"); return false; }
var track = tracks[0], best = Infinity;
tracks.forEach(function (t) {
var d = Math.abs(t.x - egg.x);
if (d < best) { best = d; track = t; }
});
var arbiter = {
swappedColl: false,
getB: function () { return { body: { c2obj: { inst: track } } }; },
totalKE: function () { return 0; },
contacts: []
};
phys.Arbiter = arbiter;
phys.swapped = false;
var ran = safe("end run", function () { return origTrigger.call(rt, postCollide, egg); });
phys.Arbiter = null;
setStatus(ran ? "run ended" : "run already over");
return !!ran;
}

function setSpeed(factor) { speedFactor = factor; }

function applySpeed() {
if (!ready) return;
list(T.tyre).forEach(function (t) {
var v = t.instance_vars, cur = v[1];
if (t.__emApplied === undefined || cur !== t.__emApplied) t.__emBase = cur;
var want = t.__emBase * speedFactor;
if (cur !== want) v[1] = want;
t.__emApplied = want;
});
list(T.car).forEach(function (c) {
var v = c.instance_vars, cur = v[9];
if (c.__emApplied === undefined || cur !== c.__emApplied) c.__emBase = cur;
var want = speedFactor > 0 ? c.__emBase / speedFactor : c.__emBase;
if (cur !== want) v[9] = want;
c.__emApplied = want;
});
}

function computeFlatY() {
var pieces = list(T.track);
if (!pieces.length) return null;
var cars = list(T.car);
var ref = cars.length ? cars[0].x : null;
var best = null;
pieces.forEach(function (p) {
if (ref === null) { if (best === null || p.x < best.x) best = p; return; }
if (best === null || Math.abs(p.x - ref) < Math.abs(best.x - ref)) best = p;
});
return best ? best.y : null;
}

function setPieceFlat(p, y) {
if (p.y !== y) p.y = y;
if (p.angle !== 0) p.angle = 0;
if (p.set_bbox_changed) p.set_bbox_changed();
var ph = physicsOf(p);
if (ph && ph.body) {
if (ph.body.setPos && window.cp && cp.v) ph.body.setPos(cp.v(p.x, y));
if (ph.body.setAngle) ph.body.setAngle(0);
}
}

function applyFlat() {
if (!ready || !state.flat) return;
if (flatY === null) flatY = computeFlatY();
if (flatY === null) return;
list(T.track).forEach(function (p) {
if (p.y !== flatY || p.angle !== 0) setPieceFlat(p, flatY);
});
}

function setFlat(on) {
state.flat = on;
flatY = on ? computeFlatY() : null;
setStatus(on ? "flat map on" : "flat map off");
}

function regenMap() {
if (!ready) return false;
if (typeof rt.DestroyInstance !== "function") { setStatus("can't clear track"); return false; }
list(T.track).slice().forEach(function (p) { rt.DestroyInstance(p); });
call("Init_TrackData");
call("Init_Track");
flatY = null;
setStatus("map regenerated");
return true;
}

function tryInit() {
var r = window.cr_getC2Runtime && window.cr_getC2Runtime();
if (!r || !r.all_global_vars || !r.running_layout || !r.types) return false;
if (typeof window.c2_callFunction !== "function") return false;
rt = r;
if (!findGlobal("myCoins") || !rt.types[T.egg]) return false;
installTriggerHook();
safe("camera", installCameraHook);
ready = true;
return true;
}

function slowTick() {
if (!ready) return;
trackHolder();
if (pendingScore !== null && list(T.egg).length) {
applyScore(pendingScore);
pendingScore = null;
}
maintainPower("MAGNET", state.infMagnet);
maintainPower("FREEZE", state.infFreeze);
}

function debug() {
var info = {
ready: ready, inRun: inRun(), state: state, speedFactor: speedFactor, pendingScore: pendingScore, holder: holder, flatY: flatY,
gameSequence: getVar("gameSequence"), SEQ_GP: getVar("SEQ_GP"), GAME_START: getVar("GAME_START"),
myScore: getVar("myScore"), myBestDistance: getVar("myBestDistance"), SCORE_PER_PIXEL: getVar("SCORE_PER_PIXEL"),
hasC2CallFunction: typeof window.c2_callFunction
};
console.log(info);
[["eggs", T.egg], ["cars", T.car], ["tyres", T.tyre], ["bars", T.bar], ["pickups", T.pickup], ["bestText", T.bestText], ["track", T.track]].forEach(function (p) {
console.log(p[0] + ":", list(p[1]).map(function (i) {
return { uid: i.uid, x: Math.round(i.x), y: Math.round(i.y), angle: i.angle, text: i.text, vars: i.instance_vars && i.instance_vars.slice() };
}));
});
return info;
}

var CSS = [
"#em-panel{position:fixed;top:12px;right:12px;width:230px;z-index:2147483647;",
"font:13px/1.35 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#fff;",
"background:#000;border:1px solid #fff;border-radius:8px;",
"user-select:none;-webkit-user-select:none;text-transform:lowercase;box-sizing:border-box}",
"#em-panel *{text-transform:lowercase;box-sizing:border-box;box-shadow:none;text-shadow:none}",
"#em-panel .em-head{display:flex;align-items:center;justify-content:space-between;padding:8px 8px 8px 12px;",
"cursor:move;border-bottom:1px solid #fff;font-weight:700}",
"#em-panel .em-min{width:24px;height:24px;border:1px solid #fff;border-radius:6px;background:#000;",
"color:#fff;font-size:16px;line-height:20px;cursor:pointer;padding:0}",
"#em-panel .em-body{padding:8px 12px 12px;max-height:75vh;overflow:auto}",
"#em-panel.em-collapsed .em-body{display:none}",
"#em-panel label{display:flex;align-items:center;gap:8px;padding:3px 0;cursor:pointer}",
"#em-panel input[type=checkbox]{width:15px;height:15px;accent-color:#fff;margin:0}",
"#em-panel .em-row{display:flex;gap:6px;margin:6px 0;align-items:center}",
"#em-panel .em-lab{margin-top:8px;font-size:12px;opacity:.85}",
"#em-panel input[type=number]{flex:1;min-width:0;width:0;padding:5px 7px;border-radius:6px;border:1px solid #fff;",
"background:#000;color:#fff;font:inherit;outline:none;-moz-appearance:textfield;appearance:textfield}",
"#em-panel input[type=number]::-webkit-inner-spin-button,#em-panel input[type=number]::-webkit-outer-spin-button{",
"-webkit-appearance:none;margin:0}",
"#em-panel input[type=range]{flex:1;accent-color:#fff}",
"#em-panel .em-val{width:44px;text-align:right;font-size:12px}",
"#em-panel .em-status{min-height:16px;font-size:12px;opacity:.85;margin-top:4px}",
"#em-panel button.em-btn{padding:5px 9px;border:1px solid #fff;border-radius:6px;background:#000;",
"color:#fff;font:inherit;cursor:pointer;white-space:nowrap}",
"#em-panel button.em-btn:hover{background:#fff;color:#000}"
].join("");

var panel, minBtn;

function el(tag, attrs, text) {
var n = document.createElement(tag);
if (attrs) for (var k in attrs) n.setAttribute(k, attrs[k]);
if (text != null) n.textContent = text;
return n;
}

function addToggle(parent, key, label, onChange) {
var lab = el("label");
var cb = el("input", { type: "checkbox" });
cb.addEventListener("change", function () {
if (!ready) { cb.checked = false; return; }
state[key] = cb.checked;
onChange(cb.checked);
});
lab.appendChild(cb);
lab.appendChild(document.createTextNode(label));
parent.appendChild(lab);
return cb;
}

function addButton(parent, label, onClick) {
var b = el("button", { type: "button", "class": "em-btn" }, label);
b.addEventListener("click", onClick);
parent.appendChild(b);
return b;
}

function addNumberSetter(parent, name, onApply) {
var row = el("div", { "class": "em-row" });
var input = el("input", { type: "number", min: "0", step: "1", placeholder: name });
row.appendChild(input);
addButton(row, "set " + name, function () {
var n = Math.floor(Number(input.value));
if (input.value === "" || !isFinite(n) || n < 0) return;
onApply(n);
});
parent.appendChild(row);
}

function addSpeedSlider(parent) {
parent.appendChild(el("div", { "class": "em-lab" }, "car speed"));
var row = el("div", { "class": "em-row" });
var input = el("input", { type: "range", min: "0", max: "500", step: "5", value: "100" });
var val = el("span", { "class": "em-val" }, "100%");
input.addEventListener("input", function () {
var pct = Number(input.value);
val.textContent = pct + "%";
setSpeed(pct / 100);
});
row.appendChild(input);
row.appendChild(val);
parent.appendChild(row);
}

function stopInputLeak(node) {
["keydown", "keyup", "keypress", "pointerdown", "mousedown", "touchstart", "wheel"].forEach(function (type) {
node.addEventListener(type, function (e) { e.stopPropagation(); }, false);
});
}

function makeDraggable(node, handle) {
var dragging = false, dx = 0, dy = 0;
handle.addEventListener("pointerdown", function (e) {
if (e.target === minBtn) return;
dragging = true;
var r = node.getBoundingClientRect();
dx = e.clientX - r.left;
dy = e.clientY - r.top;
node.style.right = "auto";
node.style.left = r.left + "px";
node.style.top = r.top + "px";
if (handle.setPointerCapture) handle.setPointerCapture(e.pointerId);
e.preventDefault();
});
handle.addEventListener("pointermove", function (e) {
if (!dragging) return;
node.style.left = Math.min(Math.max(0, e.clientX - dx), window.innerWidth - 60) + "px";
node.style.top = Math.min(Math.max(0, e.clientY - dy), window.innerHeight - 40) + "px";
});
var stop = function () { dragging = false; };
handle.addEventListener("pointerup", stop);
handle.addEventListener("pointercancel", stop);
}

function buildPanel() {
var style = el("style");
style.textContent = CSS;
document.head.appendChild(style);

panel = el("div", { id: "em-panel" });
stopInputLeak(panel);

var head = el("div", { "class": "em-head" });
head.appendChild(el("span", null, "mod menu"));
minBtn = el("button", { type: "button", "class": "em-min", title: "minimize" }, "–");
head.appendChild(minBtn);
panel.appendChild(head);

var body = el("div", { "class": "em-body" });

var invCb = addToggle(body, "invincible", "invincible egg", function () {});
var magCb = addToggle(body, "infMagnet", "infinite magnet", function (on) {
if (on) {
lastTry.MAGNET = 0;
if (!startPower("MAGNET")) setStatus("couldn't start magnet yet, retrying");
} else stopPower("MAGNET");
});
var frzCb = addToggle(body, "infFreeze", "infinite freeze egg", function (on) {
if (on) {
lastTry.FREEZE = 0;
if (!startPower("FREEZE")) setStatus("couldn't start freeze yet, retrying");
} else stopPower("FREEZE");
});
var flatCb = addToggle(body, "flat", "flat map", function (on) { setFlat(on); });

var btnRow = el("div", { "class": "em-row" });
addButton(btnRow, "spawn extra egg", function () { spawnEgg(); });
body.appendChild(btnRow);

var btnRow2 = el("div", { "class": "em-row" });
addButton(btnRow2, "unflip car", function () { unflipCar(); });
addButton(btnRow2, "end run", function () { endRun(); });
body.appendChild(btnRow2);

var btnRow3 = el("div", { "class": "em-row" });
addButton(btnRow3, "regenerate map", function () { regenMap(); });
body.appendChild(btnRow3);

addSpeedSlider(body);

addNumberSetter(body, "coins", setCoins);
addNumberSetter(body, "score", setScore);
addNumberSetter(body, "best", setBest);

statusEl = el("div", { "class": "em-status" });
body.appendChild(statusEl);

panel.appendChild(body);
do
