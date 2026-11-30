(function () {
  "use strict";
  if (window.EggyMods) return;


  var INF_TIME = 1000000;
  var rt = null;
  var ready = false;
  var speedFactor = 1;
  var pendingScore = null;
  var lastTry = { MAGNET: 0, FREEZE: 0 };
  var state = { invincible: false, infMagnet: false, infFreeze: false };

  var T = { egg: "t5", car: "t3", tyre: "t4", bar: "t42", pickup: "t25", bestText: "t40" };

  function safe(label, fn) {
    try { return fn(); } catch (err) { console.error("[mod menu] " + label + ":", err); }
  }

  function findGlobal(name) {
    var list = rt && rt.all_global_vars;
    if (!list) return null;
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].name === name) return list[i];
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
    return getVar("gameSequence") === getVar("SEQ_GP");
  }

  var statusEl, statusTimer;
  function setStatus(msg) {
    if (!statusEl) return;
    statusEl.textContent = msg;
    clearTimeout(statusTimer);
    statusTimer = setTimeout(function () { statusEl.textContent = ""; }, 4000);
  }

  function installTriggerHook() {
    var postCollide = window.cr && cr.behaviors && cr.behaviors.rojoChipmunkBeta &&
      cr.behaviors.rojoChipmunkBeta.prototype.cnds.onPostCollide;
    var original = rt.trigger;
    rt.trigger = function (method) {
      if (state.invincible && postCollide && method === postCollide) return false;
      return original.apply(this, arguments);
    };
  }

  function findBars(type) {
    return list(T.bar).filter(function (b) {
      var v = b.instance_vars;
      return v && v[8] === type && v[7];
    });
  }

  function startPower(type) {
    var eggs = list(T.egg), cars = list(T.car);
    if (!inRun() || !eggs.length || !cars.length) return false;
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
    if (inRun() && list(T.egg).length) {
      applyScore(n);
      pendingScore = null;
      setStatus("score set to " + n + "m");
    } else {
      pendingScore = n;
      setStatus("score " + n + "m will apply when a run starts");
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

  function spawnEgg() {
    if (!ready) return false;
    if (!list(T.car).length) { setStatus("start a run first"); return false; }
    var before = list(T.egg).slice();
    var base = before[0];
    if (!call("Spawn_aEgg")) return false;
    list(T.egg).forEach(function (e) {
      if (before.indexOf(e) < 0) {
        e.y -= 250;
        if (base) e.instance_vars[2] = base.instance_vars[2];
        e.set_bbox_changed();
      }
    });
    return true;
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
      var want = c.__emBase / speedFactor;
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
    ready = true;
    return true;
  }

  function slowTick() {
    if (!ready) return;
    if (pendingScore !== null && inRun() && list(T.egg).length) {
      applyScore(pendingScore);
      pendingScore = null;
    }
    maintainPower("MAGNET", state.infMagnet);
    maintainPower("FREEZE", state.infFreeze);
  }

  function debug() {
    var info = {
      ready: ready, inRun: ready && inRun(), state: state, speedFactor: speedFactor, pendingScore: pendingScore,
      gameSequence: getVar("gameSequence"), SEQ_GP: getVar("SEQ_GP"), GAME_START: getVar("GAME_START"),
      myScore: getVar("myScore"), myBestDistance: getVar("myBestDistance"), SCORE_PER_PIXEL: getVar("SCORE_PER_PIXEL"),
      hasC2CallFunction: typeof window.c2_callFunction
    };
    console.log(info);
    [["eggs", T.egg], ["cars", T.car], ["tyres", T.tyre], ["bars", T.bar], ["pickups", T.pickup], ["bestText", T.bestText]].forEach(function (p) {
      console.log(p[0] + ":", list(p[1]).map(function (i) {
        return { uid: i.uid, x: Math.round(i.x), y: Math.round(i.y), text: i.text, vars: i.instance_vars && i.instance_vars.slice() };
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
    var row = el("div", { "class": "em-row" });
    var input = el("input", { type: "range", min: "50", max: "300", step: "5", value: "100" });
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
      if (on) { lastTry.MAGNET = 0; if (!startPower("MAGNET")) setStatus("magnet will start once a run is going"); }
      else stopPower("MAGNET");
    });
    var frzCb = addToggle(body, "infFreeze", "infinite freeze egg", function (on) {
      if (on) { lastTry.FREEZE = 0; if (!startPower("FREEZE")) setStatus("freeze will start once a run is going"); }
      else stopPower("FREEZE");
    });

    addButton(body, "spawn extra egg", function () { spawnEgg(); });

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
    debug: debug
  };

  function start() { safe("build", buildPanel); }

  if (document.body) {
    start();
  } else {
    document.addEventListener("DOMContentLoaded", start);
  }
})();
