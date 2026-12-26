(() => {
  'use strict';
  const defaults = Object.freeze({ bufferSeconds: 6, seekThreshold: 0.7, adjustSpeed: true });
  const checks = {
    bufferSeconds: n => Number.isInteger(n) && n >= 0 && n <= 30,
    seekThreshold: n => Number.isFinite(n) && n >= 0.3 && n <= 3 && Number.isInteger(n * 10),
    adjustSpeed: flag => typeof flag === 'boolean'
  };

  function valid(input) {
    return Object.keys(checks).every(key => checks[key](input?.[key]));
  }

  function normalize(input) {
    const result = { ...defaults };
    for (const key of Object.keys(checks)) {
      if (checks[key](input?.[key])) result[key] = input[key];
    }
    return result;
  }

  globalThis.SideBySceneSettings = Object.freeze({ defaults, normalize, valid });
})();
