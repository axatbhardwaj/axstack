// Serialized into each frame. The clock and DOM can also replay a recorded trace.
export async function observePaint(readGlass, scope = window) {
  const { document, performance } = scope;
  const findings = new Map();
  const painted = new Map();
  const maxWindows = 10;
  let endless = false;

  // Chromium omits custom properties from computed CSS animation keyframes.
  function customProperty(name, sheets = [...document.styleSheets, ...document.adoptedStyleSheets]) {
    for (const sheet of sheets) {
      let rules;
      try {
        rules = (sheet.styleSheet ?? sheet).cssRules;
      } catch {
        return 'an inaccessible stylesheet';
      }
      if (!rules) continue;
      if (sheet instanceof scope.CSSKeyframesRule) {
        if (sheet.name !== name) continue;
        for (const frame of rules) {
          const key = [...frame.style].find((property) => property.startsWith('--'));
          if (key) return key;
        }
      } else {
        const key = customProperty(name, rules);
        if (key) return key;
      }
    }
  }

  function finishAnimations() {
    let activity;
    for (const animation of document.getAnimations()) {
      const { effect } = animation;
      const { endTime } = effect.getComputedTiming();
      if (endTime !== Infinity) {
        if (!Number.isFinite(endTime) || animation.playState === 'finished') continue;
        if (animation.playbackRate === 0 && animation.currentTime === endTime) continue;
      }
      const keys = effect.getKeyframes().flatMap(Object.keys);
      const direct = keys.some((key) => key === 'color' || key.startsWith('background'));
      const indirect = !direct && (keys.find((key) => key.startsWith('--'))
        ?? (animation.animationName && customProperty(animation.animationName)));
      const target = (effect.target?.localName ?? 'document') + (effect.pseudoElement ?? '');
      if (endTime === Infinity) {
        if (!direct && !indirect) continue;
        endless = true;
        const detail = indirect
          ? `endless animation may affect audited paint via ${indirect}`
          : 'endless animation changes audited paint';
        findings.set(target, { rule: 'rest-state-unstable', target, detail });
      } else {
        // Finishing a flash can restore the previous snapshot before the next read.
        if (direct || indirect) activity ??= target;
        if (animation.playbackRate === 0) animation.currentTime = endTime;
        else animation.finish();
      }
    }
    return activity;
  }

  let previous;
  let canonical;
  let changedTarget;
  let quietSince;
  let quietFrames = 0;
  let windowStart;
  let frames = 0;
  let changed = false;
  let windows = 0;

  function sample(frame) {
    const activity = finishAnimations();
    const current = readGlass();
    if (!(current?.width > 0) || typeof current.dark !== 'boolean'
      || !Array.isArray(current.elements) || !current.elements.length || !Array.isArray(current.findings)) {
      throw Error('missing paint evidence');
    }
    const next = JSON.stringify(current);
    const now = performance.now();
    windowStart ??= now;
    if (previous && activity) changedTarget ??= activity;
    if (next !== canonical) {
      if (previous) {
        const index = previous.elements.findIndex((entry, i) =>
          JSON.stringify(entry) !== JSON.stringify(current.elements[i]));
        changedTarget ??= current.elements[index]?.target ?? previous.elements[index]?.target
          ?? current.elements[previous.elements.length]?.target ?? 'document';
      }
      for (const finding of current.findings) findings.set(JSON.stringify(finding), finding);
      for (const element of current.elements) {
        const { path, target, shell, mark, alpha, image, background } = element;
        if ((shell || !mark) && (alpha > 0 || image !== 'none')) {
          const paint = { path, target, shell, alpha, image, background };
          painted.set(JSON.stringify(paint), paint);
        }
      }
      previous = current;
    }
    if (activity || next !== canonical) {
      if (canonical !== undefined) changed = true;
      canonical = next;
      quietSince = now;
      quietFrames = 0;
    } else if (frame) {
      quietFrames++;
    }
    if (frame && ++frames >= 9 && now - windowStart >= 200) {
      if (changed) windows++;
      windowStart = now;
      frames = 0;
      changed = false;
    }
    return quietFrames >= 9 && now - quietSince >= 200;
  }

  return new Promise((resolve, reject) => {
    let done = false;
    let confirming = false;
    const mutations = new scope.MutationObserver(() => check('mutation'));
    function stop() {
      done = true;
      mutations.disconnect();
    }
    function check(event) {
      if (done) return;
      try {
        const quiet = sample(event === 'frame');
        if (endless || windows >= maxWindows) {
          stop();
          if (!endless) findings.set('limit', {
            rule: 'rest-state-unstable', target: changedTarget,
            detail: `audited state kept changing across ${maxWindows} sampling windows`,
          });
          resolve({ ...previous, unstable: true, painted: [...painted.values()], findings: [...findings.values()] });
        } else if (quiet && event === 'confirm') {
          stop();
          resolve(previous);
        } else if (event === 'confirm') {
          confirming = false;
        } else if (event === 'start' || event === 'frame') {
          // Keep observing while later callbacks in this rendering turn run.
          if (quiet && !confirming) {
            confirming = true;
            scope.setTimeout(() => check('confirm'), 0);
          }
          scope.requestAnimationFrame(() => check('frame'));
        }
      } catch (error) {
        stop();
        reject(error);
      }
    }
    mutations.observe(document, { subtree: true, attributes: true, characterData: true, childList: true });
    check('start');
  });
}
