/* Local output selection for the selected tab. No stream capture or relay. */
(function (root) {
  class SessionAudioRouter {
    constructor({ mediaDevices, elements }) {
      this.mediaDevices = mediaDevices;
      this.elements = elements;
      this.changed = new Map();
      this.generation = 0;
      this.pending = null;
      this.stopping = null;
    }

    async outputs() {
      if (typeof this.mediaDevices?.enumerateDevices !== 'function') throw new Error('audio_unsupported');
      const devices = await this.mediaDevices.enumerateDevices();
      const outputs = [{ id: '', label: '' }];
      const seen = new Set(['', 'default', 'communications']);
      for (const device of devices) {
        if (device.kind !== 'audiooutput' || typeof device.deviceId !== 'string' ||
            typeof device.label !== 'string' || !device.label || seen.has(device.deviceId)) continue;
        seen.add(device.deviceId);
        outputs.push({ id: device.deviceId, label: device.label });
        if (outputs.length === 32) break;
      }
      return outputs;
    }

    async route(id) {
      if (typeof id !== 'string') throw new Error('audio_output');
      if (this.pending || this.stopping || this.changed.size) throw new Error('audio_busy');
      const generation = this.generation;
      const task = this.apply(id, generation).catch(async error => {
        await this.restore();
        throw error;
      });
      this.pending = task;
      try { return await task; }
      finally { this.pending = null; }
    }

    async apply(id, generation) {
      const outputs = await this.outputs();
      if (!outputs.some(output => output.id === id)) throw new Error('audio_output');
      const elements = Array.from(this.elements()).filter(el => el.isConnected);
      if (!elements.length) throw new Error('audio_no_media');
      if (elements.length > 32 || elements.some(el => typeof el.setSinkId !== 'function' ||
          typeof el.sinkId !== 'string')) throw new Error('audio_unsupported');
      for (const element of elements) {
        if (generation !== this.generation) throw new Error('audio_cancelled');
        if (!element.isConnected || element.sinkId === id) continue;
        this.changed.set(element, { previous: element.sinkId, selected: id });
        await element.setSinkId(id);
      }
      if (generation !== this.generation) throw new Error('audio_cancelled');
      return elements.filter(el => el.isConnected && el.sinkId === id).length;
    }

    async restore() {
      for (const [element, { previous, selected }] of this.changed) {
        // Do not undo a later output selection made outside this module.
        if (element.sinkId === selected) {
          try { await element.setSinkId(previous); }
          catch { continue; }
        }
        this.changed.delete(element);
      }
      if (this.changed.size) throw new Error('audio_restore_failed');
    }

    stop() {
      this.generation++;
      if (this.stopping) return this.stopping;
      const pending = this.pending;
      this.stopping = (async () => {
        if (pending) {
          try { await pending; } catch { /* The pending route is being cancelled. */ }
        }
        await this.restore();
      })().finally(() => { this.stopping = null; });
      return this.stopping;
    }
  }
  if (typeof module === 'object' && module.exports) module.exports = { SessionAudioRouter };
  else root.SessionAudioRouter = SessionAudioRouter;
})(globalThis);
