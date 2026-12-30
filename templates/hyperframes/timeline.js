/*
 * HeyGen HyperFrames Deterministic Clock Timeline
 * Composition ID: noir-shorts-factory
 * Registers window.__timelines["noir-shorts-factory"] for frame-accurate seeking.
 */

(function initNoirHyperFrames() {
  const COMPOSITION_ID = "noir-shorts-factory";

  function createFallbackTimeline(totalDurationSec, onSeek) {
    let currentTime = 0;
    return {
      paused: () => true,
      duration: () => totalDurationSec,
      time(value) {
        if (typeof value === "number") {
          currentTime = Math.max(0, Math.min(totalDurationSec, value));
          onSeek(currentTime);
          return this;
        }
        return currentTime;
      },
      seek(value) {
        return this.time(value);
      },
      progress(value) {
        if (typeof value === "number") {
          const clamped = Math.max(0, Math.min(1, value));
          return this.time(clamped * totalDurationSec);
        }
        return totalDurationSec > 0 ? currentTime / totalDurationSec : 0;
      },
    };
  }

  function renderSubtitleWords(container, cue, localProgress) {
    if (!container) return;
    if (!cue) {
      container.innerHTML = "";
      container.style.opacity = "0";
      return;
    }

    const words = cue.text.trim().split(/\s+/).slice(0, 5);
    const highlightNormalized = (cue.highlightWord || "").toUpperCase();
    container.innerHTML = "";

    for (const word of words) {
      const span = document.createElement("span");
      span.className = "subtitle-word";
      const cleanWord = word.replace(/[.,¿?¡!]/g, "").toUpperCase();
      if (highlightNormalized && cleanWord.includes(highlightNormalized)) {
        span.classList.add("is-highlight");
      }
      span.textContent = word;
      container.appendChild(span);
    }

    // Subtle deterministic pop-in during the first 18% of the subtitle cue
    const popFactor = localProgress < 0.18 ? 0.92 + (localProgress / 0.18) * 0.11 : 1.0;
    container.style.opacity = "1";
    container.style.transform = `scale(${popFactor.toFixed(4)})`;
  }

  function applyCompositionAtTime(manifest, timeSec) {
    const stage = document.getElementById("clip-stage");
    const subtitleBox = document.getElementById("subtitle-box");
    const grainEl = document.getElementById("film-grain");

    if (grainEl) {
      const frameIdx = Math.floor(timeSec * manifest.fps);
      const offsetX = ((frameIdx * 7) % 13) - 6;
      const offsetY = ((frameIdx * 11) % 13) - 6;
      grainEl.style.transform = `translate(${offsetX}px, ${offsetY}px)`;
    }

    if (stage) {
      const clipNodes = stage.querySelectorAll(".clip");
      for (const node of clipNodes) {
        const start = Number(node.getAttribute("data-start") || "0");
        const dur = Number(node.getAttribute("data-duration") || "3");
        const active = timeSec >= start && timeSec < start + dur;
        node.classList.toggle("is-active", active);
        if (active) {
          const p = Math.max(0, Math.min(1, (timeSec - start) / Math.max(0.001, dur)));
          const cameraMove = node.getAttribute("data-camera-move") || "slow_push_in";
          let transform = "scale(1)";
          if (cameraMove === "slow_push_in") {
            transform = `scale(${(1 + p * 0.06).toFixed(4)})`;
          } else if (cameraMove === "subtle_zoom_out") {
            transform = `scale(${(1.06 - p * 0.06).toFixed(4)})`;
          } else if (cameraMove === "slow_pan_left") {
            transform = `scale(1.05) translateX(${(2 - p * 4).toFixed(2)}%)`;
          } else if (cameraMove === "slow_pan_right") {
            transform = `scale(1.05) translateX(${(-2 + p * 4).toFixed(2)}%)`;
          }
          node.style.transform = transform;
        }
      }
    }

    const activeCue = manifest.subtitles.find(
      (cue) => timeSec >= cue.startSec && timeSec < cue.endSec,
    );
    if (activeCue) {
      const localProgress =
        (timeSec - activeCue.startSec) / Math.max(0.001, activeCue.endSec - activeCue.startSec);
      renderSubtitleWords(subtitleBox, activeCue, localProgress);
    } else {
      renderSubtitleWords(subtitleBox, null, 0);
    }
  }

  function hydrateDom(manifest) {
    const root = document.getElementById("noir-composition");
    const line1 = document.getElementById("header-line-1");
    const line2 = document.getElementById("header-line-2");
    const stage = document.getElementById("clip-stage");

    if (root) {
      root.setAttribute("data-duration", String(manifest.durationSec));
      root.setAttribute("data-fps", String(manifest.fps));
    }
    if (line1) line1.textContent = manifest.header.line1;
    if (line2) {
      line2.textContent = manifest.header.line2;
      line2.classList.toggle("is-muted-yellow", manifest.header.line2ColorHex === "#D4C46A");
      line2.classList.toggle("is-light-gray", manifest.header.line2ColorHex === "#B8B8B8");
    }

    if (stage && manifest.clips.length > 0) {
      stage.innerHTML = "";
      for (const clip of manifest.clips) {
        const el = document.createElement("div");
        el.className = "clip";
        el.setAttribute("data-clip-id", clip.id);
        el.setAttribute("data-start", String(clip.startSec));
        el.setAttribute("data-duration", String(clip.durationSec));
        el.setAttribute("data-track-index", String(clip.trackIndex));
        el.setAttribute("data-style", clip.style);
        el.setAttribute("data-camera-move", clip.cameraMove);

        const visual = document.createElement("div");
        visual.className =
          clip.style === "modern_2d"
            ? "clip-visual clip-modern-2d"
            : "clip-visual clip-rubber-hose";

        const badge = document.createElement("span");
        badge.className = "clip-badge";
        badge.textContent = clip.captionLabel;

        if (clip.mediaSrc) {
          const isVideo = /\.(mp4|webm|mov)(\?.*)?$/i.test(clip.mediaSrc);
          const mediaEl = document.createElement(isVideo ? "video" : "img");
          mediaEl.className = "clip-media";
          mediaEl.src = clip.mediaSrc;
          if (isVideo) {
            mediaEl.muted = true;
            mediaEl.playsInline = true;
            mediaEl.preload = "auto";
          } else {
            mediaEl.alt = clip.captionLabel;
          }
          mediaEl.onerror = () => {
            mediaEl.remove();
            visual.appendChild(badge);
          };
          visual.appendChild(mediaEl);
        } else {
          visual.appendChild(badge);
        }

        el.appendChild(visual);
        stage.appendChild(el);
      }
    }
  }

  function registerTimeline(manifest) {
    window.__timelines = window.__timelines || {};

    if (window.gsap && typeof window.gsap.timeline === "function") {
      const proxy = { t: 0 };
      const tl = window.gsap.timeline({ paused: true });
      tl.to(proxy, {
        t: manifest.durationSec,
        duration: manifest.durationSec,
        ease: "none",
        onUpdate: () => applyCompositionAtTime(manifest, proxy.t),
      });
      window.__timelines[COMPOSITION_ID] = tl;
    } else {
      window.__timelines[COMPOSITION_ID] = createFallbackTimeline(manifest.durationSec, (t) =>
        applyCompositionAtTime(manifest, t),
      );
    }

    applyCompositionAtTime(manifest, 0);
  }

  async function boot() {
    let manifest = {
      compositionId: COMPOSITION_ID,
      fps: 30,
      durationSec: 90,
      header: {
        line1: "EL VENENO EN TU SARTÉN",
        line2: "(1998 — TEFLÓN / C8)",
        line2ColorHex: "#D4C46A",
      },
      clips: [],
      subtitles: [],
    };

    try {
      const resp = await fetch("./hyperframes.json");
      if (resp.ok) {
        manifest = await resp.json();
      }
    } catch {
      // Standalone file:// preview falls back to inline DOM defaults
    }

    hydrateDom(manifest);
    registerTimeline(manifest);
  }

  if (typeof window !== "undefined") {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", () => {
        void boot();
      });
    } else {
      void boot();
    }
  }
})();
