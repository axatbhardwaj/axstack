// Serialized into each frame. The clock and DOM can also replay a recorded trace.
export async function observePaint(readGlass, scope = window) {
  const { document, performance } = scope;
  const findings = new Map();
  const painted = new Map();
  const maxWindows = 10;
  let endless = false;

  function finishAnimations() {
    for (const animation of document.getAnimations()) {
      const { effect } = animation;
      const { endTime } = effect.getComputedTiming();
      if (endTime === Infinity) {
        const changesPaint = effect.getKeyframes().some((frame) =>
          Object.keys(frame).some((key) => key === 'color' || key.startsWith('background')));
        if (!changesPaint) continue;
        endless = true;
        const target = (effect.target?.localName ?? 'document') + (effect.pseudoElement ?? '');
        findings.set(target, {
          rule: 'rest-state-unstable', target, detail: 'endless animation changes audited paint',
        });
      } else if (Number.isFinite(endTime) && animation.playState !== 'finished') {
        if (animation.playbackRate === 0) animation.currentTime = endTime;
        else animation.finish();
      }
    }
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
    finishAnimations();
    const current = readGlass();
    if (!(current?.width > 0) || typeof current.dark !== 'boolean'
      || !Array.isArray(current.elements) || !current.elements.length || !Array.isArray(current.findings)) {
      throw Error('missing paint evidence');
    }
    const next = JSON.stringify(current);
    const now = performance.now();
    windowStart ??= now;
    if (next !== canonical) {
      if (previous) {
        changed = true;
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
