function defaults() {
  return {
    instrumentMode: 'native',
    merge: 'auto',
    commandPlayback: false,
    redstoneLayout: 'conveyor',
    baseTps: 20,
    transposeSemitones: 0,
    autoWire: true,
    laneSharing: true,
    laneRide: true,
    centerLead: true,
    annotateLanes: false,
    laneShareSparseBelow: 50,
    dMax: 14,
    commandChainBudget: 65536,
    author: 'MusicboxMC',
    outOfRange: 'warn',
    custom: {},
    excludeTracks: [],
    sample: false,
    sampleAutoSync: true,
    preset: 'native',
  };
}

export { defaults };
