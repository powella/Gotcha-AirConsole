// Stand-in for the AirConsole SDK, injected into the game pages by the harness.
//
// It gives the tests three things the real SDK cannot: devices that connect and
// disconnect on command, a log of every message the page sends, and a movable
// animation clock so the 75 s turn deadline can be reached without waiting.
(function () {
  if (window.__stubInstalled) return;
  window.__stubInstalled = true;

  class StubAirConsole {
    constructor(opts) {
      this.opts = opts || {};
      this.onConnect = null;
      this.onDisconnect = null;
      this.onMessage = null;
      this.onReady = null;
      this.onMasterControllerChange = null;
      this.listeners = {};
      this.sent = [];
      this.pictureRequests = [];
      // The controllers that have loaded the game, in arrival order. The real
      // SDK reports the master controller from this list (premium devices
      // first), and lets a newer SDK move the master with a change event.
      this.controllers = [];
      this.masterOverride = undefined;
      // Round boundaries signalled by the screen, oldest first.
      this.rounds = [];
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

    // Like the real API, size is a pixel count that defaults to 64. The
    // requested size is recorded so the harness can check what was asked for.
    getProfilePicture(deviceId, size) {
      this.pictureRequests.push({ deviceId, size: size || 64 });
      return (window.__pictures && window.__pictures[deviceId]) || null;
    }

    // The real screen-only call: it maps connected controllers to player
    // numbers and tells the platform where a round starts and stops.
    setActivePlayers(maxPlayers) {
      if (this.getDeviceId() !== StubAirConsole.SCREEN) {
        throw new Error('Only the AirConsole.SCREEN can set the active players!');
      }
      this.rounds.push(maxPlayers);
    }

    getDeviceId() {
      return 0;
    }

    getMasterControllerDeviceId() {
      if (this.masterOverride !== undefined) return this.masterOverride;
      return this.controllers.length ? this.controllers[0] : undefined;
    }

    // Event-style SDKs only: the callback is onMasterControllerChange.
    addEventListener(type, fn) {
      if (!this.listeners[type]) this.listeners[type] = [];
      if (typeof fn === 'function') this.listeners[type].push(fn);
    }

    on(type, fn) {
      this.addEventListener(type, fn);
    }

    vibrate(pattern) {
      this.sent.push({ kind: 'vibrate', pattern, t: performance.now() });
    }

    setCustomDeviceId() {}
  }

  StubAirConsole.SCREEN = 0;
  StubAirConsole.MASTER_CONTROLLER_CHANGE = 'MASTER_CONTROLLER_CHANGE';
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
      const ac = window.__ac;
      if (ac && !ac.controllers.includes(deviceId)) ac.controllers.push(deviceId);
      if (ac && ac.onConnect) ac.onConnect(deviceId);
    },
    disconnect(deviceId) {
      const ac = window.__ac;
      if (ac) {
        ac.controllers = ac.controllers.filter((id) => id !== deviceId);
        if (ac.masterOverride === deviceId) ac.masterOverride = undefined;
      }
      if (ac && ac.onDisconnect) ac.onDisconnect(deviceId);
    },
    // AirConsole's own master change: move the master to this device and report
    // it through the callback and the MASTER_CONTROLLER_CHANGE event.
    masterChange(deviceId) {
      const ac = window.__ac;
      if (!ac) return;
      ac.masterOverride = deviceId;
      if (typeof ac.onMasterControllerChange === 'function') ac.onMasterControllerChange(deviceId);
      const event = (window.AirConsole && window.AirConsole.MASTER_CONTROLLER_CHANGE) || 'MASTER_CONTROLLER_CHANGE';
      for (const fn of ac.listeners[event] || []) fn(deviceId);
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
