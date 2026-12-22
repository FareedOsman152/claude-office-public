// What the app does when the page cannot get WebGL (renderer/scene.js sends
// gl:failed): restart without the graphics card, or ask first. A restart
// stops every running session, so with sessions running it never happens by
// itself. Also when Chromium may give up on the graphics card after GPU
// crashes (gpuCrashCounter). Plain functions with no Electron, so they can
// be tested.

// Chromium flags for drawing without the graphics card (software rendering).
const SOFTWARE_GL = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-gpu-compositing'];

// soft: the app already draws without the graphics card. running: the
// sessions running in both profiles.
// 'ignore': nothing more to try. 'relaunch': restart now, nothing is lost.
// 'ask': a restart would stop sessions, so ask (glFailedQuestion).
/** @param {{ soft: boolean, running: number }} opts @returns {'ignore' | 'relaunch' | 'ask'} */
function glFailedAction({ soft, running }) {
  if (soft) return 'ignore';
  return running > 0 ? 'ask' : 'relaunch';
}

// The options for dialog.showMessageBox() when `running` sessions would stop.
// Escape or closing the dialog answers -1, which is no button: nothing happens.
/** @param {number} running */
function glFailedQuestion(running) {
  const n = running === 1 ? '1 session is' : `${running} sessions are`;
  const stops = running === 1 ? '1 session' : `${running} sessions`;
  return {
    type: /** @type {const} */ ('warning'),
    title: 'Claude Office',
    message: 'The 3D office cannot be drawn.',
    detail: `The graphics card is not responding. ${n} still running, and nothing has been stopped.\n\n` +
      'Try again: load the office again. The sessions keep running.\n\n' +
      'Restart without the graphics card: stop the sessions and start the app again with slower drawing. ' +
      'Their conversations are saved: open each desk to resume it.',
    buttons: ['Try again', `Restart without the graphics card (stops ${stops})`],
    defaultId: 0,
    cancelId: -1,
    noLink: true,
  };
}

// What the answer to glFailedQuestion() means: 'reload' the page, 'restart'
// the app, or null (Escape, dialog closed): do nothing.
/** @param {unknown} response @returns {'reload' | 'restart' | null} */
function glFailedAnswer(response) {
  if (response === 0) return 'reload';
  if (response === 1) return 'restart';
  return null;
}

// Chromium stops using the graphics card for good (no WebGL until the app
// restarts) when its GPU process crashes a 3rd time with less than 5 minutes
// between crashes (it forgives one crash per 5 quiet minutes). A graphics
// driver that resets now and then does that, and the 3D office stays gone
// while the sessions run on. This switch turns that limit
// off; main.js sets it before the app is ready. Chromium reads it at every
// crash, so taking it away later brings the limit back.
const GPU_CRASH_LIMIT_SWITCH = 'disable-gpu-process-crash-limit';

// Without the limit, a GPU process that dies at every start is started again
// some 185 times a second, for ever, and the app never falls back to software
// drawing (bin/claude-office's retry, gl:failed). So 5 GPU crashes within 30 s
// count as such a loop; real driver resets came no closer than 3 in 33 s.
const GPU_CRASH_LOOP = { count: 5, withinMs: 30_000 };

// Counts the app's child-process-gone events. gone() answers true exactly once:
// at the GPU crash that completes a fast loop, when the switch must go.
// Other process types and clean exits do not count. now: Date.now().
/** @param {{ count: number, withinMs: number }} [loop] */
function gpuCrashCounter({ count, withinMs } = GPU_CRASH_LOOP) {
  /** @type {number[]} */
  let recent = [];
  let looped = false;
  return {
    /** @param {{ type: string, reason: string }} details @param {number} now @returns {boolean} */
    gone(details, now) {
      if (looped || details.type !== 'GPU' || details.reason === 'clean-exit') return false;
      recent = recent.filter((t) => now - t < withinMs);
      recent.push(now);
      if (recent.length < count) return false;
      looped = true;
      return true;
    },
  };
}

// Did the app die at its start, as it does when the graphics process cannot
// run (a broken driver)? Then bin/start.js starts it once more without the
// graphics card. code, signal: how Electron ended; ms: how long it ran.
// Died: killed by a signal, or an exit code from 128 (a shell's code for a
// signal; the crash codes of Windows are far larger). A stop that someone
// asked for (Ctrl+C, kill, a closed terminal) is not one.
const START_CRASH_MS = 15_000;
/** @param {{ code: number | null, signal: string | null, ms: number }} end */
function startCrashed({ code, signal, ms }) {
  if (!(ms < START_CRASH_MS)) return false;
  if (signal) return !['SIGINT', 'SIGTERM', 'SIGHUP'].includes(signal);
  return code !== null && code >= 128;
}

module.exports = { startCrashed, START_CRASH_MS, SOFTWARE_GL, glFailedAction, glFailedQuestion, glFailedAnswer, GPU_CRASH_LIMIT_SWITCH, GPU_CRASH_LOOP, gpuCrashCounter };
