import { generateOfficialScramble } from '../utils/scrambleCore.js';

self.onmessage = (event) => {
  const { id, eventId, customLength } = event.data || {};
  try {
    const scramble = generateOfficialScramble(eventId, customLength);
    self.postMessage({ id, eventId, scramble });
  } catch (err) {
    self.postMessage({
      id,
      eventId,
      error: err?.message || String(err),
    });
  }
};
