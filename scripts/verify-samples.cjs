const assert = require('node:assert/strict');

// Observe the app's actual decoder, including its first note, without playing through the speakers.
async function verifySamples(page, open) {
  await page.addInitScript(() => {
    const decoded = new Set();
    const used = new Set();
    const ready = new Promise((resolve) => {
      window.finishDecoding = resolve;
    });
    const decode = BaseAudioContext.prototype.decodeAudioData;
    BaseAudioContext.prototype.decodeAudioData = async function (bytes) {
      const sample = await decode.call(this, bytes);
      await ready;
      decoded.add(sample);
      return sample;
    };
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      if (decoded.has(this.buffer)) used.add(this.buffer);
      this.disconnect();
      return start.apply(this, args);
    };
    window.sampleCounts = () => [decoded.size, used.size];
    window.checkSamples = () => {
      BaseAudioContext.prototype.decodeAudioData = decode;
      AudioBufferSourceNode.prototype.start = start;
      return [...decoded].every(
        (sample) => sample.duration > 0 && sample.getChannelData(0).some((v) => v !== 0),
      );
    };
  });
  await open();
  assert.equal(await page.locator('#requestSamples').count(), 0);
  await page.click('#trySounds');
  const pads = page.locator('#pads button');
  assert.equal(await pads.count(), 16);
  await pads.evaluateAll((buttons) => buttons.forEach((button) => button.click()));
  await page.evaluate(() => window.finishDecoding());
  await page.waitForFunction(() => window.sampleCounts()[1] === 16 && window.sampleCounts()[0] === 21, null, {
    timeout: 5000,
  });
  assert.equal(await page.evaluate(() => window.checkSamples()), true);
  await page.click('#exitSounds');
  console.log('Decoded 21 bundled samples, played 16 distinct original instruments.');
}

module.exports = { verifySamples };
