const $ = (id) => {
  const element = document.getElementById(id);
  if (!element) throw new Error(`missing element #${id}`);
  return element;
};

const state = {
  step: 1,
  /** Absolute path of the chosen MIDI, as returned by the main process. */
  midiPath: null,
  midiRevision: undefined,
  /** SongSummary from analyze(). */
  song: null,
  /** TrackSummary[] plus the user's selection. */
  tracks: [],
  /** Source track index whose lane is kept closest to the listener. */
  leadTrackIndex: null,
  /** 'velocity' | 'balance' | 'manual' | null */
  leadBasis: null,
  /** Whether the smart recommendation is the one in force; any manual edit clears it. */
  smartSelection: true,
  /** The routing summary the last measurement produced, or null before one ran. */
  smartMeasured: null,
  /** The options that produced the last recommendation. */
  smartSignature: '',
  /** Bumped per measurement so a slow answer cannot overwrite newer settings. */
  smartToken: 0,
  /** Last layout measurement shown by developer mode on the configuration step. */
  devMeasure: null,
  /** Exact output path and token from the native save dialog. */
  output: null,
  choosingOutput: false,
  /**
   * Remembered between launches by the main process: the folder last written to, and
   * whether the resource-pack reminder was muted for good.
   */
  prefs: { lastOutputDir: null, packPromptMuted: false },
  result: null,
  checkedResult: null,
  previewScale: 1,
  previewView: { x0: 0, z0: 0 },
  previewFocus: null,
  /** 'extended' keeps the five-slot piano range; 'native' follows every MIDI instrument. */
  instrumentMode: 'extended',
  transposeSemitones: 0,
  transposePreview: null,
  dMax: 14,
  redstoneLayout: 'conveyor',
  outOfRange: 'warn',
  backend: 'redstone',
  /** 'off' | 'same' | 'force' - one value, because merge and force-merge conflict. */
  merge: 'off',
  /** Fold sparse tracks onto neighbouring lanes. Independent of the merge choice. */
  laneSharing: true,
  /** A source track with fewer notes than this counts as sparse; mirrors the main default. */
  laneShareSparseBelow: 50,
  /** Center the lead lane in Z so the player stands on it. Can be the wider layout. */
  centerLead: true,
  /** Write lane signs into the schematic so the player can tell which lane is the lead. */
  annotateLanes: true,
  autoWire: true,
  laneRide: true,
  author: 'MusicboxMC',
  commandBudget: 65536,
  baseTps: 20,
  sound: true,
};

export { $, state };
