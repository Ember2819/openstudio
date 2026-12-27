import { h } from '../util.js';
import { PC_NAMES, SCALES } from '../agent/music/theory.js';
import { noteScale, stampPitches, pitchedChannel } from '../notescale.js';
import { showMenuBelow } from './menu.js';

const MODES = {
  major: 'Major', minor: 'Natural minor', harmonic_minor: 'Harmonic minor', melodic_minor: 'Melodic minor',
  dorian: 'Dorian', phrygian: 'Phrygian', lydian: 'Lydian', mixolydian: 'Mixolydian', locrian: 'Locrian',
  pentatonic_major: 'Major pentatonic', pentatonic_minor: 'Minor pentatonic', blues: 'Blues',
};
const CHORDS = {
  'Major': [0, 4, 7], 'Minor': [0, 3, 7], 'Power': [0, 7, 12], 'Sus2': [0, 2, 7], 'Sus4': [0, 5, 7],
  'Diminished': [0, 3, 6], 'Augmented': [0, 4, 8], 'Major 7': [0, 4, 7, 11], 'Minor 7': [0, 3, 7, 10],
  'Dominant 7': [0, 4, 7, 10], 'Minor 9': [0, 3, 7, 10, 14], 'Major 9': [0, 4, 7, 11, 14], 'Add 9': [0, 4, 7, 14],
};

const DIATONIC = { 'Scale triad': 3, 'Scale seventh': 4 };
const INPUTS = { typing: 'Typing keyboard', midi: 'MIDI devices', keys: 'On-screen piano keys' };

export function pianoScale(app, S, invalidate) {
  const { store } = app;
  const scaleLabel = h('span');
  const scaleBtn = h('button', { class: 'dd pr-scale', 'aria-haspopup': 'menu' }, scaleLabel, h('span', { class: 'caret' }, '▼'));
  const stampLabel = h('span');
  const chordBtn = h('button', {
    class: 'dd pr-stamp', 'aria-haspopup': 'menu',
    'data-hint': 'Stamp a chord with Draw or Paint · Scale chords follow the key · Named chords keep their intervals',
  }, stampLabel, h('span', { class: 'caret' }, '▼'));

  function refresh() {
    const key = S.scale;
    const pitched = pitchedChannel(store.selectedChannel);
    const active = key && pitched && (key.edit || Object.keys(INPUTS).some((k) => key[k]));
    const bypass = key && !pitched;
    scaleLabel.textContent = !key ? 'Scale off' : key.label;
    scaleBtn.classList.toggle('snapping', !!active);
    scaleBtn.dataset.hint = bypass ? 'Scale snapping is bypassed for drums and sliced samples'
      : active ? `${key.label} · Snapping ${[key.edit && 'Draw and move', ...Object.keys(INPUTS).map((k) => key[k] && INPUTS[k])].filter(Boolean).join(', ')}`
        : 'Highlight a scale · Choose whether to snap notes and live input';
    scaleBtn.setAttribute('aria-label', `Scale, ${key?.label ?? 'off'}${active || bypass ? ', ' + scaleBtn.dataset.hint : ''}`);
    stampLabel.textContent = S.chord ? `Stamp · ${S.chord}` : 'Stamp off';
    chordBtn.classList.toggle('snapping', !!S.chord);
  }
  function set(key) {
    S.scale = app.ui.noteScale = key;
    if (!key && DIATONIC[S.chord]) S.chord = null;
    refresh();
    app.emit('noteScale');
    invalidate();
  }
  function scaleMenu() {
    const key = S.scale;
    const root = key?.root ?? 0, mode = key?.mode ?? 'major';
    function choose(r, m, patch = {}) {
      set({ ...key, ...noteScale(r, SCALES[m]), mode: m, label: `${PC_NAMES[r]} ${MODES[m]}`, ...patch });
    }
    const option = (flag, label) => ({
      label, checked: !!key?.[flag], action: () => choose(root, mode, { [flag]: !key?.[flag] }),
    });
    return [
      { label: 'Scale off', checked: !key, action: () => set(null) },
      { label: `Root · ${PC_NAMES[root]}`, submenu: PC_NAMES.map((r, i) => ({ label: r, checked: root === i, action: () => choose(i, mode) })) },
      { label: `Scale · ${MODES[mode]}`, submenu: Object.entries(MODES).map(([m, label]) => ({ label, checked: key?.mode === m, action: () => choose(root, m) })) },
      { separator: true },
      { title: key ? `Snap to ${key.label}` : 'Snap to C Major' },
      option('edit', 'Draw and move notes'),
      ...Object.entries(INPUTS).map(([k, label]) => option(k, label)),
      ...(!pitchedChannel(store.selectedChannel) ? [{ title: 'Bypassed on drums and slices' }] : []),
    ];
  }
  scaleBtn.addEventListener('click', () => showMenuBelow(scaleBtn, scaleMenu()));
  app.actions.scaleMenu = scaleMenu;
  chordBtn.addEventListener('click', () => {
    const entry = (name) => ({
      label: name || 'Off (single notes)', checked: S.chord === name,
      disabled: !!DIATONIC[name] && (!S.scale || !pitchedChannel(store.selectedChannel)),
      action: () => { S.chord = name; refresh(); },
    });
    showMenuBelow(chordBtn, [
      entry(null),
      { title: S.scale?.label ?? 'Choose a scale to use these' },
      ...Object.keys(DIATONIC).map(entry),
      { separator: true }, ...Object.keys(CHORDS).map(entry),
    ]);
  });
  // A key is an editing aid for this session. Loading another project
  // must never inherit an invisible transposition from the previous song.
  store.on('project', (event) => {
    if (event?.history) refresh();
    else { S.chord = null; set(null); }
  });
  for (const event of ['selection', 'channels', 'channelParams']) store.on(event, refresh);
  refresh();

  const scale = () => pitchedChannel(store.selectedChannel) ? S.scale : null;
  function stamp(single = false, drum = false) {
    const key = drum ? null : scale();
    const c = single || drum ? null : S.chord;
    return (pitch) => stampPitches(pitch, key, CHORDS[c], DIATONIC[c]);
  }
  return { scaleBtn, chordBtn, scale, stamp };
}
