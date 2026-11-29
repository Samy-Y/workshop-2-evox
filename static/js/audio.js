window.EVOX = window.EVOX || {};

(function (ns) {
  "use strict";

  var STORAGE_KEY = "evox_audio_muted";
  var SOUND_FILES = {
    phase: "static/sounds/phase.mp3",
    vote: "static/sounds/vote.mp3",
    timer_end: "static/sounds/timer_end.mp3",
    reveal: "static/sounds/reveal.mp3",
  };

  var howls = {};
  var failedMap = {};
  var toneSynth = null;
  var audioUnlocked = false;
  var muted = localStorage.getItem(STORAGE_KEY) === "1";
  var toggleButtons = [];

  var ICON_UNMUTED =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path><path d="M19.07 4.93a10 10 0 0 1 0 14.14"></path></svg>';
  var ICON_MUTED =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><line x1="23" y1="9" x2="17" y2="15"></line><line x1="17" y1="9" x2="23" y2="15"></line></svg>';

  function initHowls() {
    if (typeof window.Howl !== "function") return;
    Object.keys(SOUND_FILES).forEach(function (key) {
      var src = ns.prefix + SOUND_FILES[key];
      howls[key] = new window.Howl({
        src: [src],
        preload: true,
        volume: 0.55,
        onloaderror: function () {
          failedMap[key] = true;
        },
        onplayerror: function () {
          failedMap[key] = true;
          playSoftFallback(key);
        },
      });
    });
  }

  function ensureToneSynth() {
    if (toneSynth) return toneSynth;
    if (typeof window.Tone === "undefined") return null;
    try {
      toneSynth = new window.Tone.PolySynth(window.Tone.Synth, {
        maxPolyphony: 6,
        oscillator: { type: "sine" },
        envelope: {
          attack: 0.014,
          decay: 0.28,
          sustain: 0.06,
          release: 0.85,
        },
      }).toDestination();
      toneSynth.volume.value = -12;
      return toneSynth;
    } catch (_e) {
      return null;
    }
  }

  // Ultra-gentle WebAudio backup if CDN Tone.js is offline
  function playNativeGentleChime(freqs, spacingMs, durationSec) {
    try {
      var AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      if (!ns._nativeAudioCtx) {
        ns._nativeAudioCtx = new AudioCtx();
      }
      var ctx = ns._nativeAudioCtx;
      if (ctx.state === "suspended") {
        ctx.resume().catch(function () {});
      }
      freqs.forEach(function (f, i) {
        var start = ctx.currentTime + (i * spacingMs) / 1000;
        var osc = ctx.createOscillator();
        var gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(f, start);
        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.linearRampToValueAtTime(0.11, start + 0.016);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + durationSec);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(start);
        osc.stop(start + durationSec + 0.02);
      });
    } catch (_e) {
      // Ignore autoplay errors silently
    }
  }

  // Soft marimba / bell sine chords via Tone.js (never harsh square/sawtooth bleeps)
  function playSoftFallback(name) {
    var synth = ensureToneSynth();
    if (synth && window.Tone && window.Tone.context && window.Tone.context.state === "running") {
      var now = window.Tone.now();
      if (name === "vote") {
        // Gentle wooden marimba tap
        synth.triggerAttackRelease("E5", "16n", now, 0.55);
      } else if (name === "phase") {
        // Warm ascending fifth chime
        synth.triggerAttackRelease("C5", "8n", now, 0.55);
        synth.triggerAttackRelease("G5", "8n", now + 0.11, 0.6);
      } else if (name === "timer_end") {
        // Mellow resonant bell (warm A4 + E5 -> D5)
        synth.triggerAttackRelease(["A4", "E5"], "4n", now, 0.55);
        synth.triggerAttackRelease(["D4", "A4"], "2n", now + 0.24, 0.5);
      } else if (name === "reveal") {
        // Uplifting soft major 7th arpeggio bell
        var notes = ["C4", "E4", "G4", "B4", "C5"];
        notes.forEach(function (n, idx) {
          synth.triggerAttackRelease(n, "4n", now + idx * 0.09, 0.52);
        });
      }
      return;
    }

    // Native gentle sine fallback if Tone context isn't running yet
    if (name === "vote") {
      playNativeGentleChime([659.25], 0, 0.22);
    } else if (name === "phase") {
      playNativeGentleChime([523.25, 783.99], 110, 0.36);
    } else if (name === "timer_end") {
      playNativeGentleChime([440.0, 659.25, 440.0], 180, 0.55);
    } else if (name === "reveal") {
      playNativeGentleChime([261.63, 329.63, 392.0, 493.88, 523.25], 90, 0.55);
    }
  }

  function unlockAudio() {
    if (audioUnlocked) return;
    audioUnlocked = true;
    if (window.Tone && typeof window.Tone.start === "function") {
      window.Tone.start().catch(function () {});
    }
    if (window.Howler && window.Howler.ctx && window.Howler.ctx.state === "suspended") {
      window.Howler.ctx.resume().catch(function () {});
    }
  }

  function refreshButtons() {
    toggleButtons.forEach(function (btn) {
      btn.classList.toggle("is-muted", muted);
      btn.setAttribute("aria-pressed", muted ? "true" : "false");
      btn.title = muted ? "Activer le son" : "Couper le son";
      var showLabel = btn.dataset.showLabel === "1";
      btn.innerHTML =
        (muted ? ICON_MUTED : ICON_UNMUTED) +
        (showLabel ? "<span>" + (muted ? "Muet" : "Son") + "</span>" : "");
    });
  }

  ns.Audio = {
    init: function () {
      initHowls();
      ["pointerdown", "keydown", "touchstart"].forEach(function (evt) {
        document.addEventListener(evt, unlockAudio, { once: false, passive: true });
      });
      refreshButtons();
    },

    isMuted: function () {
      return muted;
    },

    toggleMute: function () {
      unlockAudio();
      muted = !muted;
      localStorage.setItem(STORAGE_KEY, muted ? "1" : "0");
      refreshButtons();
      if (!muted) {
        playSoftFallback("vote");
      }
    },

    bindToggle: function (btnEl) {
      if (!btnEl) return;
      toggleButtons.push(btnEl);
      btnEl.addEventListener("click", function () {
        ns.Audio.toggleMute();
      });
      refreshButtons();
    },

    play: function (name) {
      if (muted) return;
      var h = howls[name];
      if (h && !failedMap[name] && h.state() === "loaded") {
        try {
          h.play();
          return;
        } catch (_e) {
          failedMap[name] = true;
        }
      }
      playSoftFallback(name);
    },
  };
})(window.EVOX);
