// Records audio input into the playlist: arm Record with "audio" on (Options → Record), press Play, and when playback
// or recording stops the take becomes a sample and an audio clip on a free playlist track, where it was played.
// Loop recording: each pass of the loop (or any jump of the song position) becomes its own take, stacked on new
// tracks with the earlier passes muted, like FL Studio's loop takes.
import { stripId, stripIndex } from './mixerorder.js';
import { captureStart, captureSpan, captureSeek, splitTake } from './audio/takes.js';
import { AudioRecorder, inputDelay } from './audio/recorder.js';
import { messageDialog } from './ui/dialog.js';

export function installAudioRecording(app) {
  const { transport, engine } = app;
  const rec = new AudioRecorder(engine.ctx);
  app.recorder = rec;
  transport.audioReady = () => rec.armed;
  let take = null; // { t0, step0, jumps: [{ time, step }] } while capturing
  let busy = Promise.resolve();

  // A monitoring route is also the playback destination for the dry take.
  // Keep the strip identity across reorders and undo, never across projects.
  let route = 0, session = app.store.session;
  rec.recordTrack = 0;
  rec.monitorTrack = null;
  rec.testing = false;
  const wanted = () => (transport.recording && transport.recordAudio) || rec.monitorTrack != null || rec.testing;
  rec.testInput = async (on) => {
    if (rec.testing === on) return;
    rec.testing = on;
    if (on) engine.ensure();
    await sync();
    rec.emit('change');
  };
  function applyRoute(monitor) {
    rec.recordTrack = stripIndex(app.store.project, route);
    rec.monitorTrack = monitor ? rec.recordTrack : null;
    const dest = monitor ? engine.track(rec.recordTrack).source : null;
    if (dest !== rec.monitorDest) rec.monitor(dest);
    app.store.emit('monitor');
  }
  rec.setRecordTrack = (track) => {
    if (!Number.isInteger(track) || !app.store.project.mixer[track] || rec.capturing) return false;
    route = stripId(app.store.project, track);
    applyRoute(rec.monitorTrack != null);
    return true;
  };
  rec.setMonitor = async (track) => {
    if (track != null && track !== rec.recordTrack && !rec.setRecordTrack(track)) return;
    applyRoute(track != null);
    await sync();
  };
  app.store.on('project', () => {
    if (session !== app.store.session) {
      session = app.store.session;
      route = 0;
      rec.testing = false;
      applyRoute(false);
      sync();
    } else if (route || rec.monitorTrack != null) applyRoute(rec.monitorTrack != null);
  });

  function inputFailed(err) {
    if (!wanted()) return;
    rec.testing = false;
    rec.monitorTrack = null;
    rec.monitor(null);
    app.store.emit('monitor');
    if (transport.recording && transport.recordAudio) transport.setRecordAudio(false);
    messageDialog('Audio recording', err.message + '.\n\nChoose an input under Options → Audio input, and check that OpenStudio may use the microphone.');
  }
  rec.on('lost', inputFailed);

  async function sync() {
    if (wanted() && !rec.armed) {
      try { await rec.arm(); }
      catch (err) { inputFailed(err); return; }
      if (!rec.armed) return;
    }
    const taking = transport.recording && transport.recordAudio;
    // Audio takes go into the playlist, so they record against the song.
    if (taking && rec.armed && transport.mode !== 'song') transport.setMode('song');
    if (taking && rec.armed) transport.audioPrepared();
    if (taking && transport.playing && rec.armed && !take) startTake();
    if (take && !(taking && transport.playing)) finishTake();
    if (!wanted() && !rec.capturing) rec.disarm();
  }

  function startTake() {
    take = captureStart(transport);
    take.session = app.store.session;
    take.route = route;
    take.latency = inputDelay(engine, rec.correction);
    rec.start(take.t0);
    app.emit?.('recording', true);
  }

  function finishTake() {
    const { t0, step0, jumps, session, end: stopAt, route: strip, latency } = take;
    take = null;
    const ctx = engine.ctx;
    const end = Math.min(ctx.currentTime, stopAt ?? Infinity);
    // Detach immediately. Only the project edits are serialized, so the next
    // take can start while the worklet still owes us the end of this one.
    const audio = rec.stop(end, latency);
    busy = Promise.all([busy, audio]).then(([, buffer]) => {
      if (!buffer || app.store.session !== session) return;
      const passes = splitTake(buffer, t0, step0, jumps.filter((j) => j.time > t0 && j.time < end));
      if (passes.length) app.actions.addAudioTakes(passes, stripIndex(app.store.project, strip));
    }).catch((err) => {
      messageDialog('Audio recording', 'The take was lost: ' + err.message);
    }).finally(() => {
      if (!rec.capturing) app.emit?.('recording', false);
      sync();
    });
  }

  // Save/close must wait for the worklet's final batch after Stop, including a
  // recording that started in an otherwise clean project.
  rec.whenFinished = () => busy;
  // Changing devices can supersede a pending arm. Wait for the device
  // that actually connected, even if the original request was cancelled.
  rec.on('change', () => { if (rec.armed && transport.pending === 'opening') sync(); });
  transport.on('change', () => { sync(); });
  transport.on('seek', ({ time }) => {
    if (take) {
      captureSeek(take, time);
      if (rec.active) rec.active.from = take.t0;
    }
  });
  transport.on('recordSpan', (span) => {
    if (!take) return;
    captureSpan(take, span);
    if (rec.active) rec.active.from = take.t0;
  });
  return rec;
}
