// Stand-in for the AirConsole SDK, injected into the game pages by the harness.
//
// It gives the tests three things the real SDK cannot: devices that connect and
// disconnect on command, a log of every message the page sends, and a movable
// animation clock so the 45 s turn deadline can be reached without waiting.
(function () {
  if (window.__stubInstalled) return;
  window.__stubInstalled = true;

  class StubAirConsole {
    constructor() {
      this.onConnect = null;
      this.onDisconnect = null;
      this.onMessage = null;
      this.onReady = null;
      this.sent = [];
      window.__ac = this;
      setTimeout(() => typeof this.onReady === 'function' && this.onReady(), 0);
    }

    message(deviceId, data) {
      this.sent.push({
        kind: 'message',
        deviceId,
        data: data === undefined ? undefined : JSON.parse(JSON.stringify(data)),
        t: performance.now(),
      });
    }

    broadcast(data) {
      this.sent.push({ kind: 'broadcast', data: JSON.parse(JSON.stringify(data)), t: performance.now() });
    }

    getNickname(deviceId) {
      return (window.__nicknames && window.__nicknames[deviceId]) || null;
    }

    getProfilePicture(deviceId) {
      return (window.__pictures && window.__pictures[deviceId]) || null;
    }

    getDeviceId() {
      return 0;
    }

    getMasterControllerDeviceId() {
      return null;
    }

    vibrate(pattern) {
      this.sent.push({ kind: 'vibrate', pattern, t: performance.now() });
    }

    setCustomDeviceId() {}
  }

  window.AirConsole = StubAirConsole;

  // The screen schedules turns from the animation-frame timestamp, so shifting
  // that timestamp moves the turn clock without touching real timers.
  const raf = window.requestAnimationFrame
    ? window.requestAnimationFrame.bind(window)
    : ((cb) => setTimeout(() => cb(performance.now()), 16));
  window.__clockOffset = 0;
  window.requestAnimationFrame = (cb) => raf((t) => cb(t + window.__clockOffset));
  window.__warp = (ms) => {
    window.__clockOffset += ms;
  };

  window.__fire = {
    connect(deviceId) {
      if (window.__ac && window.__ac.onConnect) window.__ac.onConnect(deviceId);
    },
    disconnect(deviceId) {
      if (window.__ac && window.__ac.onDisconnect) window.__ac.onDisconnect(deviceId);
    },
    message(deviceId, data) {
      if (window.__ac && window.__ac.onMessage) window.__ac.onMessage(deviceId, data);
    },
    messages() {
      return window.__ac ? window.__ac.sent : [];
    },
    clear() {
      if (window.__ac) window.__ac.sent.length = 0;
    },
  };
})();
