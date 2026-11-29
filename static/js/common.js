window.EVOX = window.EVOX || {};

(function (ns) {
  "use strict";

  // Compute relative root prefix cleanly whether accessed at /, /stage, or /presenter
  function getRelativePrefix() {
    var p = window.location.pathname || "";
    if (p.endsWith("/stage/") || p.endsWith("/presenter/")) {
      return "../";
    }
    return "";
  }

  ns.prefix = getRelativePrefix();

  ns.esc = function (val) {
    if (val === null || val === undefined) return "";
    return String(val)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  };

  ns.logoHTML = function (variant) {
    var file = variant === "white" ? "logo_evox_white.png" : "logo_evox_black.png";
    var src = ns.prefix + "static/assets/" + file;
    return (
      '<span class="evox-brand">' +
      '<img class="evox-logo-img" src="' +
      src +
      '" alt="E-VOX" onerror="this.parentElement.classList.add(\'is-fallback\')">' +
      '<span class="evox-logo-fallback">E-VOX</span>' +
      "</span>"
    );
  };

  ns.api = async function (endpoint, options) {
    var opts = Object.assign({ method: "GET", headers: {} }, options || {});
    var headers = Object.assign({ Accept: "application/json" }, opts.headers || {});

    if (opts.body && typeof opts.body === "object" && !(opts.body instanceof FormData)) {
      headers["Content-Type"] = "application/json";
      opts.body = JSON.stringify(opts.body);
    }
    opts.headers = headers;
    opts.credentials = "same-origin";

    var cleanEndpoint = endpoint.replace(/^\/+/, "");
    var res = await fetch(ns.prefix + cleanEndpoint, opts);
    var data = null;
    try {
      data = await res.json();
    } catch (_e) {
      data = {};
    }
    if (!res.ok) {
      var err = new Error((data && data.error) || "Erreur réseau (" + res.status + ")");
      err.status = res.status;
      err.payload = data;
      throw err;
    }
    return data;
  };

  // Toast Notification
  var toastTimeout = null;
  ns.toast = function (message, isError) {
    var el = document.getElementById("nb-toast");
    if (!el) {
      el = document.createElement("div");
      el.id = "nb-toast";
      el.className = "nb-toast";
      document.body.appendChild(el);
    }
    el.textContent = message;
    el.classList.toggle("is-error", Boolean(isError));
    el.classList.add("is-visible");
    if (toastTimeout) clearTimeout(toastTimeout);
    toastTimeout = setTimeout(function () {
      el.classList.remove("is-visible");
    }, 3100);
  };

  // Drift-free Clock-Synchronized Timer Manager
  ns.Timer = {
    clockOffsetSec: 0,
    running: false,
    endTs: null,
    remainingSec: 0,
    durationSec: 0,
    lastExpiredEndKey: null,
    onExpire: null,

    sync: function (serverNowTs, timerObj) {
      if (typeof serverNowTs === "number" && serverNowTs > 0) {
        this.clockOffsetSec = serverNowTs - Date.now() / 1000;
      }
      if (!timerObj) return;
      this.running = Boolean(timerObj.running);
      this.endTs = timerObj.end_ts !== null && timerObj.end_ts !== undefined ? Number(timerObj.end_ts) : null;
      this.remainingSec = Number(timerObj.remaining_sec || 0);
      this.durationSec = Number(timerObj.duration_sec || 0);
    },

    getRemaining: function () {
      if (this.running && this.endTs !== null) {
        var nowServer = Date.now() / 1000 + this.clockOffsetSec;
        var rem = this.endTs - nowServer;
        if (rem <= 0) {
          var key = String(Math.round(this.endTs));
          if (this.lastExpiredEndKey !== key) {
            this.lastExpiredEndKey = key;
            if (typeof this.onExpire === "function") {
              this.onExpire();
            }
          }
          return 0;
        }
        return rem;
      }
      return Math.max(0, this.remainingSec);
    },

    formatMMSS: function (seconds) {
      var total = Math.max(0, Math.ceil(seconds - 0.05));
      var mins = Math.floor(total / 60);
      var secs = total % 60;
      return (mins < 10 ? "0" + mins : String(mins)) + ":" + (secs < 10 ? "0" + secs : String(secs));
    },
  };
})(window.EVOX);
